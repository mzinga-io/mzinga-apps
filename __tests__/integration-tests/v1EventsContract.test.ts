/**
 * Contract of the v1 event path on a running instance (decision EV1).
 *
 * Reads a real message from RabbitMQ and checks the properties and the shape
 * consumers in production rely on. The unit contract test
 * (__tests__/unit-tests/contracts) pins the exact bytes; this one checks what
 * actually reaches the broker. Don't relax it: put new properties or fields on
 * the v2 path (`mzinga_events_v2`).
 */
import { config } from "dotenv";
import { Connection } from "rabbitmq-client";
import type { AsyncMessage, Consumer } from "rabbitmq-client";
import { BusConfiguration } from "../../src/messageBusService";
config();

jest.setTimeout(30000);
const { PAYLOAD_PUBLIC_SERVER_URL, API_KEY, RABBITMQ_URL } = process.env;

const ROUTING_KEY = "HOOKSURL_ORGANIZATIONS_AFTERCHANGE";
const V1_DATA_KEYS = [
  "hook",
  "data",
  "doc",
  "originalDoc",
  "findMany",
  "previousDoc",
  "operation",
];

describe("contract: v1 events on the broker (EV1)", () => {
  const queueName = `test_v1_contract-${crypto.randomUUID()}`;
  const organization = {
    name: `org-v1-contract-${crypto.randomUUID().substring(0, 20)}`,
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
        exchanges: [BusConfiguration.MZingaEventsDurable],
        queueBindings: [
          {
            exchange: BusConfiguration.MZingaEventsDurable.exchange,
            routingKey: ROUTING_KEY,
          },
        ],
      },
      async (msg) => {
        // Other tests create organizations too: keep only ours.
        if (msg.body?.data?.doc?.name === organization.name) {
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
        headers: {
          "Content-Type": "application/json",
          Authorization: `users API-Key ${API_KEY}`,
        },
        body: JSON.stringify(organization),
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
        {
          method: "DELETE",
          headers: { Authorization: `users API-Key ${API_KEY}` },
        },
      );
    }
    await consumer?.close().catch(() => undefined);
    await connection?.queueDelete(queueName).catch(() => undefined);
    await connection?.close().catch(() => undefined);
  });

  it("keeps the v1 AMQP properties", async () => {
    const msg = await received;
    expect(msg.exchange).toBe("mzinga_events");
    expect(msg.routingKey).toBe(ROUTING_KEY);
    expect(msg.contentType).toBe("application/json");
    expect(msg.contentEncoding).toBeUndefined();
    expect(msg.durable).toBe(true);
    expect(typeof msg.timestamp).toBe("number");
    // Properties v1 never set: adding any of them changes what consumers see.
    expect(msg.messageId).toBeUndefined();
    expect(msg.correlationId).toBeUndefined();
    expect(msg.type).toBeUndefined();
    expect(msg.appId).toBeUndefined();
    expect(Object.keys(msg.headers || {})).toEqual([]);
  });

  it("keeps the v1 body shape", async () => {
    const { body } = await received;
    expect(Object.keys(body)).toEqual(["type", "data"]);
    expect(body.type).toBe(ROUTING_KEY);
    expect(body.data.hook).toStrictEqual({
      envKey: ROUTING_KEY,
      key: "organizations",
      type: "afterChange",
    });
    expect(V1_DATA_KEYS).toEqual(
      expect.arrayContaining(Object.keys(body.data)),
    );
    expect(body.data.operation).toBe("create");
    expect(body.data.doc.id).toBe(organizationId);
  });
});
