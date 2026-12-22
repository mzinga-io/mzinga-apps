/**
 * Contract of the default event path on a running instance since Mzinga
 * apps 2.0: HOOKSURL_* subscriptions publish envelope v2 (a structured
 * CloudEvent) to `mzinga_events_v2`, through the outbox.
 *
 * Reads a real message from RabbitMQ. The CI job sets
 * HOOKSURL_ORGANIZATIONS_AFTERCHANGE=rabbitmq without HOOKS_ENVELOPE_VERSION.
 * The v1 opt-out is covered by v1EventsContract.test.ts.
 */
import { config } from "dotenv";
import { Connection } from "rabbitmq-client";
import type { AsyncMessage, Consumer } from "rabbitmq-client";
import { BusConfiguration } from "../../src/messageBusService";
import { OwnerId } from "../../test-helpers/owner";
config();

jest.setTimeout(30000);
const { PAYLOAD_PUBLIC_SERVER_URL, API_KEY, RABBITMQ_URL } = process.env;

const ROUTING_KEY = "HOOKSURL_ORGANIZATIONS_AFTERCHANGE";
const AUTH = `api-clients API-Key ${API_KEY}`;

const BodyOf = (msg: AsyncMessage): Record<string, any> =>
  Buffer.isBuffer(msg.body)
    ? JSON.parse(msg.body.toString("utf8"))
    : typeof msg.body === "string"
      ? JSON.parse(msg.body)
      : msg.body;

describe("contract: v2 events on the broker (default since apps 2.0)", () => {
  const queueName = `test_v2_contract-${crypto.randomUUID()}`;
  const organization = {
    name: `org-v2-contract-${crypto.randomUUID().substring(0, 20)}`,
    invoices: {
      vat: "1234567890",
      address: "Street number 1",
      email: "integration@tests.com",
    },
  };
  let connection: Connection;
  let consumer: Consumer;
  let organizationId: string | undefined;
  let received: Promise<AsyncMessage>;

  beforeAll(async () => {
    connection = new Connection(RABBITMQ_URL);
    await connection.onConnect(10000);
    let resolveMessage: (msg: AsyncMessage) => void;
    received = new Promise((resolve) => (resolveMessage = resolve));
    consumer = connection.createConsumer(
      {
        queue: queueName,
        queueOptions: {
          durable: true,
          autoDelete: false,
          arguments: { "x-queue-type": "quorum" },
        },
        exchanges: [BusConfiguration.MZingaEventsV2],
        queueBindings: [
          {
            exchange: BusConfiguration.MZingaEventsV2.exchange,
            routingKey: ROUTING_KEY,
          },
        ],
      },
      async (msg) => {
        // Other tests create organizations too: keep only ours.
        if (BodyOf(msg)?.data?.doc?.name === organization.name) {
          resolveMessage(msg);
        }
        return 0;
      },
    );
    await new Promise<void>((resolve) => consumer.once("ready", resolve));

    const response = await fetch(
      `${PAYLOAD_PUBLIC_SERVER_URL}/api/organizations`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: AUTH },
        body: JSON.stringify({ ...organization, by: await OwnerId() }),
      },
    );
    if (response.status >= 299) {
      throw `There was an error: ${response.status}. ${await response.text()}`;
    }
    organizationId = (await response.json()).doc.id;
  });

  afterAll(async () => {
    if (organizationId) {
      await fetch(
        `${PAYLOAD_PUBLIC_SERVER_URL}/api/organizations/${organizationId}`,
        { method: "DELETE", headers: { Authorization: AUTH } },
      );
    }
    await consumer?.close().catch(() => undefined);
    await connection?.queueDelete(queueName).catch(() => undefined);
    await connection?.close().catch(() => undefined);
  });

  it("publishes a structured CloudEvent to mzinga_events_v2", async () => {
    const msg = await received;
    const envelope = BodyOf(msg);
    expect(msg.exchange).toBe("mzinga_events_v2");
    expect(msg.routingKey).toBe(ROUTING_KEY);
    expect(msg.contentType).toBe("application/cloudevents+json");
    expect(msg.durable).toBe(true);
    expect(msg.messageId).toBe(envelope.id);
    expect(msg.type).toBe(ROUTING_KEY);
    expect(msg.headers).toEqual(
      expect.objectContaining({
        "mzinga-tenant": envelope.tenant,
        "mzinga-origin": envelope.origin,
        "mzinga-hops": envelope.hops,
      }),
    );
  });

  it("wraps the v1 payload in the envelope", async () => {
    const envelope = BodyOf(await received);
    expect(envelope).toEqual(
      expect.objectContaining({
        specversion: "1.0",
        id: expect.stringMatching(/^[0-9A-Z]{26}$/),
        type: ROUTING_KEY,
        subject: `organizations/${organizationId}`,
        datacontenttype: "application/json",
        schemaversion: "2",
      }),
    );
    expect(envelope.data.hook).toStrictEqual({
      envKey: ROUTING_KEY,
      key: "organizations",
      type: "afterChange",
    });
    expect(envelope.data.operation).toBe("create");
    expect(envelope.data.doc.id).toBe(organizationId);
  });
});
