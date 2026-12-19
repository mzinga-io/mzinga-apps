/**
 * Contract of the v1 event path (decision EV1).
 *
 * Tenants upgrade mzinga-apps automatically, and consumers in production parse
 * these messages as they are. Since Mzinga apps 2.0, HOOKSURL_* subscriptions
 * use v2 by default; consumers that opt back into v1 (HOOKS_ENVELOPE_VERSION=1,
 * or a stored subscription on v1) must get the same bytes as before:
 * exchange, routing key, publish options, body and HTTP request. New features
 * go to the v2 path (`mzinga_events_v2`) instead.
 *
 * If a test here fails, the change breaks existing consumers. Don't update the
 * expected values: move the change to the v2 path, or keep it for Mzinga 2.0.
 */
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from "@jest/globals";
import type { CollectionConfig, FieldBase } from "mzinga/types";
import { Connection } from "rabbitmq-client";
import {
  DISPATCHER_MARKER,
  WebHookRegistry,
  WebHooks,
} from "../../../src/hooks/WebHooks";
import { CreateDeliver } from "../../../src/events/outbox/StartOutbox";
import { Outbox, OutboxStore } from "../../../src/events/outbox/OutboxStore";
import type {
  OutboxCollection,
  OutboxRecord,
} from "../../../src/events/outbox/OutboxStore";
import type { EventSubscriptionDoc } from "../../../src/events/subscriptions/SubscriptionModel";
import { messageBusService } from "../../../src/messageBusService";

jest.mock("rabbitmq-client", () => ({
  Connection: jest.fn(),
}));

jest.mock("../../../src/utils/MZingaLogger", () => ({
  MZingaLogger: {
    Instance: {
      error: jest.fn(),
      debug: jest.fn(),
      info: jest.fn(),
      warn: jest.fn(),
    },
  },
}));

type Hook = ((args?: object) => Promise<unknown>) & {
  [DISPATCHER_MARKER]?: string;
};
const dispatcherOf = (hooks: unknown): Hook =>
  ([] as Hook[])
    .concat((hooks as Hook[]) || [])
    .find((fn) => fn?.[DISPATCHER_MARKER]) as Hook;

const collection = (): CollectionConfig => ({
  slug: "stories",
  fields: [{ name: "title", type: "text" }],
});

// A stored event-subscriptions document on envelope v1.
const v1SubscriptionDoc = (
  overrides: Partial<EventSubscriptionDoc>,
): EventSubscriptionDoc => ({
  id: "sub-1",
  key: "stories-v1",
  enabled: true,
  collectionSlug: "stories",
  events: ["afterChange"],
  targetType: "http",
  envelopeVersion: "1",
  ...overrides,
});

const RABBITMQ_ENV = { RABBITMQ_URL: "amqp://localhost:5672" };
// HOOKSURL_* subscriptions are v2 by default: this keeps them on v1.
const V1_ENV = { HOOKS_ENVELOPE_VERSION: "1" };

// Hook arguments as core passes them to a collection afterChange hook.
const afterChangeArgs = {
  doc: { id: "64b7f0c2a1b2c3d4e5f60718", title: "Hello", status: "published" },
  previousDoc: { id: "64b7f0c2a1b2c3d4e5f60718", title: "Hi" },
  operation: "update",
};

// The exact JSON body consumers receive from RabbitMQ for that write.
const V1_RABBITMQ_BODY =
  '{"type":"HOOKSURL_STORIES_AFTERCHANGE","data":{"hook":{"envKey":"HOOKSURL_STORIES_AFTERCHANGE","key":"stories","type":"afterChange"},"doc":{"id":"64b7f0c2a1b2c3d4e5f60718","title":"Hello","status":"published"},"previousDoc":{"id":"64b7f0c2a1b2c3d4e5f60718","title":"Hi"},"operation":"update"}}';

// The exact JSON body HTTP subscribers receive for that write.
const V1_HTTP_BODY =
  '{"hook":{"envKey":"HOOKSURL_STORIES_AFTERCHANGE","key":"stories","type":"afterChange"},"doc":{"id":"64b7f0c2a1b2c3d4e5f60718","title":"Hello","status":"published"},"previousDoc":{"id":"64b7f0c2a1b2c3d4e5f60718","title":"Hi"},"operation":"update"}';

// Field-level hook (afterChange on the `title` field).
const fieldArgs = {
  data: { title: "Hello" },
  originalDoc: { title: "Hi" },
  operation: "update",
};
const V1_FIELD_RABBITMQ_BODY =
  '{"type":"HOOKSURL_STORIES_FIELD_TITLE_AFTERCHANGE","data":{"hook":{"envKey":"HOOKSURL_STORIES_FIELD_TITLE_AFTERCHANGE","key":"stories.title","type":"afterChange"},"data":{"title":"Hello"},"originalDoc":{"title":"Hi"},"operation":"update"}}';

describe("contract: v1 events (EV1)", () => {
  type Fn = (...args: unknown[]) => Promise<unknown>;
  const send = jest.fn<Fn>(() => Promise.resolve());
  const exchangeDeclare = jest.fn<Fn>(() => Promise.resolve());
  const exchangeBind = jest.fn<Fn>(() => Promise.resolve());
  let declared: unknown[] = [];
  let bound: unknown[] = [];
  const fetchMock = jest.fn<Fn>(() =>
    Promise.resolve({ ok: true, status: 200, statusText: "OK" }),
  );

  beforeAll(async () => {
    (Connection as unknown as jest.Mock).mockImplementation(() => ({
      ready: true,
      on: jest.fn(),
      exchangeDeclare,
      exchangeBind,
      createPublisher: jest.fn(() => ({ send, close: jest.fn() })),
      close: jest.fn(),
    }));
    await messageBusService.connect("amqp://localhost:5672");
    // jest.config clears mock calls before each test: keep these now.
    declared = exchangeDeclare.mock.calls.map((c) => c[0]);
    bound = exchangeBind.mock.calls.map((c) => c[0]);
  });

  beforeEach(() => {
    send.mockClear();
    fetchMock.mockClear();
    global.fetch = fetchMock as unknown as typeof fetch;
  });

  const lastSend = () => {
    expect(send).toHaveBeenCalledTimes(1);
    const [envelope, body] = send.mock.calls[0];
    return { envelope, body };
  };

  it("declares the same exchanges and binding", () => {
    expect(declared).toContainEqual({
      exchange: "mzinga_events",
      type: "topic",
    });
    expect(declared).toContainEqual({
      exchange: "mzinga_events_durable",
      type: "topic",
      durable: true,
      autoDelete: false,
      internal: true,
    });
    expect(bound).toContainEqual({
      source: "mzinga_events",
      destination: "mzinga_events_durable",
      routingKey: "#",
    });
  });

  describe.each([
    [
      "env subscription (HOOKSURL_*, HOOKS_ENVELOPE_VERSION=1)",
      () => {
        const registry = new WebHookRegistry();
        return new WebHooks(
          {
            ...RABBITMQ_ENV,
            ...V1_ENV,
            HOOKSURL_STORIES_AFTERCHANGE: "rabbitmq",
          },
          registry,
        );
      },
    ],
    [
      "stored subscription on v1 (event-subscriptions)",
      () => {
        const registry = new WebHookRegistry();
        const webHooks = new WebHooks(RABBITMQ_ENV, registry);
        registry.SetSubscriptionDocuments([
          v1SubscriptionDoc({ targetType: "rabbitmq", url: null }),
        ]);
        return webHooks;
      },
    ],
  ])("RabbitMQ, %s", (_name, build) => {
    it("publishes to mzinga_events with the routing key and only `durable`", async () => {
      const hooks = build().AttachToCollection(collection()).hooks;
      await dispatcherOf(hooks.afterChange)(afterChangeArgs);
      const { envelope } = lastSend();
      // No messageId, headers, type, correlationId or other properties:
      // rabbitmq-client then sets only deliveryMode 2, timestamp and
      // contentType application/json.
      expect(envelope).toStrictEqual({
        exchange: "mzinga_events",
        routingKey: "HOOKSURL_STORIES_AFTERCHANGE",
        durable: true,
      });
    });

    it("sends the v1 body, byte for byte", async () => {
      const hooks = build().AttachToCollection(collection()).hooks;
      await dispatcherOf(hooks.afterChange)(afterChangeArgs);
      const { body } = lastSend();
      // rabbitmq-client serializes object bodies with JSON.stringify.
      expect(typeof body).toBe("object");
      expect(JSON.stringify(body)).toBe(V1_RABBITMQ_BODY);
    });
  });

  it("sends the v1 body for field-level hooks with HOOKS_ENVELOPE_VERSION=1", async () => {
    const webHooks = new WebHooks(
      {
        ...RABBITMQ_ENV,
        ...V1_ENV,
        HOOKSURL_STORIES_FIELD_TITLE_AFTERCHANGE: "rabbitmq",
      },
      new WebHookRegistry(),
    );
    const field = webHooks.AttachToCollection(collection())
      .fields[0] as FieldBase;
    await dispatcherOf(field.hooks.afterChange)(fieldArgs);
    const { envelope, body } = lastSend();
    expect(envelope).toStrictEqual({
      exchange: "mzinga_events",
      routingKey: "HOOKSURL_STORIES_FIELD_TITLE_AFTERCHANGE",
      durable: true,
    });
    expect(JSON.stringify(body)).toBe(V1_FIELD_RABBITMQ_BODY);
  });

  it.each([
    [
      "env subscription (HOOKSURL_*, HOOKS_ENVELOPE_VERSION=1)",
      () =>
        new WebHooks(
          {
            ...V1_ENV,
            HOOKSURL_STORIES_AFTERCHANGE: "https://receiver.example/hook",
          },
          new WebHookRegistry(),
        ),
    ],
    [
      "stored subscription on v1 (event-subscriptions)",
      () => {
        const registry = new WebHookRegistry();
        const webHooks = new WebHooks({}, registry);
        registry.SetSubscriptionDocuments([
          v1SubscriptionDoc({
            targetType: "http",
            url: "https://receiver.example/hook",
          }),
        ]);
        return webHooks;
      },
    ],
  ])(
    "HTTP, %s: POSTs the v1 body with only the JSON content type",
    async (_name, build) => {
      const hooks = build().AttachToCollection(collection()).hooks;
      await dispatcherOf(hooks.afterChange)(afterChangeArgs);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [url, init] = fetchMock.mock.calls[0];
      expect(url).toBe("https://receiver.example/hook");
      expect(init).toStrictEqual({
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: V1_HTTP_BODY,
      });
    },
  );

  describe("with the outbox active", () => {
    let records: OutboxRecord[] = [];

    beforeEach(() => {
      records = [];
      Outbox.store = new OutboxStore(
        () =>
          ({
            insertOne: async (doc: OutboxRecord) => {
              records.push(doc);
            },
          }) as unknown as OutboxCollection,
      );
    });

    afterEach(() => {
      Outbox.store = null;
    });

    it("v1 stays on the direct path with HOOKS_V1_VIA_OUTBOX=false, unchanged, and is not recorded", async () => {
      const hooks = new WebHooks(
        {
          ...RABBITMQ_ENV,
          ...V1_ENV,
          HOOKS_V1_VIA_OUTBOX: "false",
          HOOKSURL_STORIES_AFTERCHANGE:
            "rabbitmq,https://receiver.example/hook",
        },
        new WebHookRegistry(),
      ).AttachToCollection(collection()).hooks;
      await dispatcherOf(hooks.afterChange)(afterChangeArgs);
      const { envelope, body } = lastSend();
      expect(envelope).toStrictEqual({
        exchange: "mzinga_events",
        routingKey: "HOOKSURL_STORIES_AFTERCHANGE",
        durable: true,
      });
      expect(JSON.stringify(body)).toBe(V1_RABBITMQ_BODY);
      expect(fetchMock.mock.calls[0][1]).toStrictEqual({
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: V1_HTTP_BODY,
      });
      expect(records).toHaveLength(0);
    });

    it("v1 through the outbox (the default) sends the same message and request", async () => {
      const hooks = new WebHooks(
        {
          ...RABBITMQ_ENV,
          ...V1_ENV,
          HOOKSURL_STORIES_AFTERCHANGE:
            "rabbitmq,https://receiver.example/hook",
        },
        new WebHookRegistry(),
      ).AttachToCollection(collection()).hooks;
      await dispatcherOf(hooks.afterChange)(afterChangeArgs);
      expect(send).not.toHaveBeenCalled();
      expect(fetchMock).not.toHaveBeenCalled();
      expect(records).toHaveLength(1);

      // The relay delivers what the dispatcher stored.
      const [record] = records;
      const deliver = CreateDeliver({}, fetchMock as unknown as typeof fetch);
      for (const destination of record.destinations) {
        await deliver(record, destination);
      }
      const { envelope, body } = lastSend();
      expect(envelope).toStrictEqual({
        exchange: "mzinga_events",
        routingKey: "HOOKSURL_STORIES_AFTERCHANGE",
        durable: true,
      });
      expect(JSON.stringify(body)).toBe(V1_RABBITMQ_BODY);
      const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(url).toBe("https://receiver.example/hook");
      // Same method, headers and body; the relay only adds a timeout signal.
      expect(init.method).toBe("POST");
      expect(init.headers).toStrictEqual({
        "Content-Type": "application/json",
      });
      expect(init.body).toBe(V1_HTTP_BODY);
    });
  });
});
