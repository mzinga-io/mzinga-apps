import type { Publisher } from "rabbitmq-client";
import { Connection } from "rabbitmq-client";
import { CLOUDEVENTS_CONTENT_TYPE } from "./events/envelope";
import type { EventEnvelope } from "./events/envelope";
import { RedactUrlCredentials } from "./utils/LogRedaction";
import { MZingaLogger } from "./utils/MZingaLogger";
const {
  TENANT = "unknown",
  ENV = "local",
  RABBITMQ_VHOST = "/",
  RABBITMQ_ACQUIRE_TIMEOUT = "",
  RABBITMQ_CONNECTION_TIMEOUT = "",
} = (process || {}).env || {};
declare type Event = {
  type: string;
  data: unknown;
};

const BusConfiguration = {
  MZingaEvents: {
    exchange: "mzinga_events",
    type: "topic",
  },
  MZingaEventsDurable: {
    exchange: "mzinga_events_durable",
    type: "topic",
    durable: true,
    autoDelete: false,
    internal: true,
  },
  /**
   * Envelope v2 (decision EV1): never shares an exchange with v1, so v1
   * consumers never receive a v2 message. Same routing keys as v1.
   */
  MZingaEventsV2: {
    exchange: "mzinga_events_v2",
    type: "topic",
    durable: true,
    autoDelete: false,
  },
};
const EventsBinding = {
  source: BusConfiguration.MZingaEvents.exchange,
  destination: BusConfiguration.MZingaEventsDurable.exchange,
  routingKey: "#",
};
type Envelope = Parameters<Publisher["send"]>[0];

/** The v1 message: frozen in 1.x (decision EV1). */
const V1Message = (event: Event): [Envelope, unknown] => [
  {
    exchange: BusConfiguration.MZingaEvents.exchange,
    routingKey: event.type,
    durable: true,
  },
  event,
];

/**
 * The v2 message (structured CloudEvent). A Buffer body keeps the CloudEvents
 * content type: rabbitmq-client overrides it with application/json for
 * object bodies.
 */
const V2Message = (envelope: EventEnvelope): [Envelope, unknown] => [
  {
    exchange: BusConfiguration.MZingaEventsV2.exchange,
    routingKey: envelope.type,
    durable: true,
    contentType: CLOUDEVENTS_CONTENT_TYPE,
    messageId: envelope.id,
    correlationId: envelope.correlationid,
    type: envelope.type,
    timestamp: Math.floor(Date.parse(envelope.time) / 1000),
    headers: {
      "mzinga-tenant": envelope.tenant,
      "mzinga-origin": envelope.origin,
      "mzinga-hops": envelope.hops,
    },
  },
  Buffer.from(JSON.stringify(envelope), "utf8"),
];

class MessageBusService {
  private connection: Connection | null = null;
  private publisher: Publisher = null;
  /**
   * The v2 exchange is declared on the first v2 publish, not at connect: a
   * missing permission on it must never stop the v1 path.
   */
  private v2Exchange: Promise<unknown> | null = null;
  /**
   * Publisher in confirm mode, used only by the outbox relay. Created on first
   * use, so the v1 publisher and its channel stay exactly as they are.
   */
  private confirmPublisher: Publisher | null = null;

  /** True only when the connection is established and the publisher exists. */
  isConnected(): boolean {
    return Boolean(this.connection?.ready && this.publisher);
  }
  async connect(url: string): Promise<void> {
    try {
      const connectionConfig = {
        connectionName: [TENANT, ENV].join("-"),
        url,
        vhost: RABBITMQ_VHOST,
        acquireTimeout: +(RABBITMQ_ACQUIRE_TIMEOUT || 20_000),
        connectionTimeout: +(RABBITMQ_CONNECTION_TIMEOUT || 10_000),
      };
      MZingaLogger.Instance?.debug(
        `RabbitMQ connection config: ${JSON.stringify({
          ...connectionConfig,
          url: RedactUrlCredentials(url),
        })}`,
      );
      this.connection = new Connection(connectionConfig);
      this.connection.on("error", (err) => {
        MZingaLogger.Instance?.error(`RabbitMQ connection error: ${err}`);
      });

      this.connection.on("connection", () => {
        MZingaLogger.Instance?.debug(
          "RabbitMQ connection successfully established",
        );
      });
      // Declare the v2 exchange again after a reconnect.
      this.connection.on("connection", () => {
        this.v2Exchange = null;
      });
      await this.connection.exchangeDeclare(BusConfiguration.MZingaEvents);
      await this.connection.exchangeDeclare(
        BusConfiguration.MZingaEventsDurable,
      );
      await this.connection.exchangeBind(EventsBinding);

      // Exchanges and the binding are declared again after every reconnect.
      this.publisher = this.connection.createPublisher({
        exchanges: [
          BusConfiguration.MZingaEventsDurable,
          BusConfiguration.MZingaEvents,
        ],
        exchangeBindings: [EventsBinding],
      });

      MZingaLogger.Instance?.debug("RabbitMQ setup completed");
    } catch (error) {
      MZingaLogger.Instance?.error(`Failed to connect to RabbitMQ: ${error}`);
      throw error;
    }
  }

  async publishEvent(event: Event): Promise<void> {
    if (!this.connection || !this.publisher) {
      throw new Error("Not connected to RabbitMQ");
    }

    try {
      const routingKey = event.type;
      await this.publisher.send(...V1Message(event));

      MZingaLogger.Instance?.debug(
        `Successfully published event to RabbitMQ: ${routingKey}`,
      );
    } catch (error) {
      MZingaLogger.Instance?.error(`Failed to publish event: ${error}`);
      throw error;
    }
  }

  private ensureV2Exchange(): Promise<unknown> {
    if (!this.v2Exchange) {
      this.v2Exchange = this.connection
        .exchangeDeclare(BusConfiguration.MZingaEventsV2)
        .catch((error) => {
          this.v2Exchange = null;
          throw error;
        });
    }
    return this.v2Exchange;
  }

  /** Publishes a v2 envelope to `mzinga_events_v2` (structured CloudEvent). */
  async publishEnvelope(envelope: EventEnvelope): Promise<void> {
    if (!this.connection || !this.publisher) {
      throw new Error("Not connected to RabbitMQ");
    }
    try {
      await this.ensureV2Exchange();
      await this.publisher.send(...V2Message(envelope));
      MZingaLogger.Instance?.debug(
        `Successfully published v2 event to RabbitMQ: ${envelope.type} ${envelope.id}`,
      );
    } catch (error) {
      MZingaLogger.Instance?.error(`Failed to publish v2 event: ${error}`);
      throw error;
    }
  }

  private ConfirmPublisher(): Publisher {
    if (!this.connection || !this.publisher) {
      throw new Error("Not connected to RabbitMQ");
    }
    if (!this.confirmPublisher) {
      this.confirmPublisher = this.connection.createPublisher({
        confirm: true,
        maxAttempts: 1,
      });
    }
    return this.confirmPublisher;
  }

  /**
   * v1 event with publisher confirms, for the outbox relay (opt-in
   * HOOKS_V1_VIA_OUTBOX). The message is identical to publishEvent's.
   */
  async publishEventConfirmed(event: Event): Promise<void> {
    await this.ConfirmPublisher().send(...V1Message(event));
  }

  /** v2 envelope with publisher confirms, for the outbox relay. */
  async publishEnvelopeConfirmed(envelope: EventEnvelope): Promise<void> {
    const publisher = this.ConfirmPublisher();
    await this.ensureV2Exchange();
    await publisher.send(...V2Message(envelope));
  }

  async close(): Promise<void> {
    this.v2Exchange = null;
    try {
      if (this.confirmPublisher) {
        await this.confirmPublisher.close();
        this.confirmPublisher = null;
      }
      if (this.publisher) {
        await this.publisher.close();
        this.publisher = null;
      }
      if (this.connection) {
        await this.connection.close();
        this.connection = null;
      }
    } catch (error) {
      MZingaLogger.Instance?.error(`Error closing RabbitMQ: ${error}`);
      throw error;
    }
  }
}
const messageBusService = new MessageBusService();

export { BusConfiguration, messageBusService };
