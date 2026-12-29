import {
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from "@jest/globals";
import type { CollectionConfig } from "mzinga/types";
import { Connection } from "rabbitmq-client";
import {
  EVENT_CONTEXT_KEY,
  EventContextMiddleware,
  ParseEventHeaders,
  ResolveEventContext,
  ResolveOrigin,
} from "../../../src/events/EventContext";
import {
  BuildEnvelope,
  CLOUDEVENTS_CONTENT_TYPE,
  EventSubject,
} from "../../../src/events/envelope";
import type { EventEnvelope } from "../../../src/events/envelope";
import type { EventSubscriptionDoc } from "../../../src/events/subscriptions/SubscriptionModel";
import { Ulid } from "../../../src/events/ulid";
import {
  DISPATCHER_MARKER,
  ParseEnvEnvelopeVersion,
  ParseEnvelopeVersion,
  WebHookRegistry,
  WebHooks,
} from "../../../src/hooks/WebHooks";
import { messageBusService } from "../../../src/messageBusService";
import { MZingaLogger } from "../../../src/utils/MZingaLogger";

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

type Fn = (...args: unknown[]) => Promise<unknown>;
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

const BASE_ENV = {
  RABBITMQ_URL: "amqp://localhost:5672",
  TENANT: "acme",
  ENV: "test",
};

// A stored event-subscriptions document; RabbitMQ unless overridden.
const rabbitSubscription = (
  overrides: Partial<EventSubscriptionDoc> = {},
): EventSubscriptionDoc => ({
  id: "sub",
  key: "stories-rabbit",
  collectionSlug: "stories",
  events: ["afterChange"],
  targetType: "rabbitmq",
  ...overrides,
});

const args = (extra: object = {}) => ({
  doc: { id: "doc-1", title: "Hello" },
  previousDoc: { id: "doc-1", title: "Hi" },
  operation: "update",
  ...extra,
});

describe("events v2 (EV1)", () => {
  describe("Ulid", () => {
    it("is 26 Crockford base32 characters and sorts by time", () => {
      const a = Ulid(1_700_000_000_000);
      const b = Ulid(1_700_000_000_001);
      expect(a).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
      expect(a.slice(0, 10) < b.slice(0, 10)).toBe(true);
      expect(Ulid()).not.toBe(Ulid());
    });
  });

  describe("event context", () => {
    it("parses valid headers and ignores invalid ones", () => {
      expect(
        ParseEventHeaders({
          "x-mzinga-origin": "kestra-flow",
          "x-mzinga-hops": "2",
          "x-correlation-id": "abc-123",
        }),
      ).toEqual({
        requestedOrigin: "kestra-flow",
        hops: 2,
        correlationId: "abc-123",
      });
      expect(
        ParseEventHeaders({
          "x-mzinga-origin": "has spaces",
          "x-mzinga-hops": "-1",
          "x-correlation-id": "x".repeat(200),
        }),
      ).toEqual({});
      expect(ParseEventHeaders({ "x-mzinga-hops": "1.5" })).toEqual({});
    });

    it("stores the parsed headers in req.context without dropping core's context", () => {
      const req = {
        headers: { "x-mzinga-hops": "1" },
        context: { existing: true },
      } as never;
      const next = jest.fn();
      EventContextMiddleware(req, {} as never, next);
      expect((req as { context: object }).context).toEqual({
        existing: true,
        [EVENT_CONTEXT_KEY]: { hops: 1 },
      });
      expect(next).toHaveBeenCalled();
    });

    it("resolves the origin from the caller, never from the header alone", () => {
      const requested = { requestedOrigin: "spoofed" };
      expect(ResolveOrigin({ id: "u1", collection: "users" }, requested)).toBe(
        "user:u1",
      );
      expect(
        ResolveOrigin(
          { id: "u1", collection: "users", _strategy: "api-key" },
          requested,
        ),
      ).toBe("apikey:u1");
      expect(
        ResolveOrigin(
          {
            id: "c1",
            name: "crm",
            collection: "api-clients",
            roles: ["editor"],
          },
          requested,
        ),
      ).toBe("apiclient:crm");
      expect(
        ResolveOrigin(
          {
            id: "c2",
            name: "kestra",
            collection: "api-clients",
            roles: [{ id: "integration" }],
          },
          requested,
        ),
      ).toBe("integration:kestra:spoofed");
      expect(
        ResolveOrigin({
          id: "c2",
          name: "kestra",
          collection: "api-clients",
          roles: ["integration"],
        }),
      ).toBe("integration:kestra");
      expect(ResolveOrigin(null, requested)).toBe("anonymous");
      expect(ResolveOrigin(undefined, {}, "local")).toBe("system");
      // Local API callers set a trusted origin in context.
      expect(
        ResolveOrigin(undefined, { origin: "system:scheduler" }, "local"),
      ).toBe("system:scheduler");
    });

    it("reads hops and correlation from the hook context", () => {
      expect(
        ResolveEventContext({
          req: { user: { id: "u1" } },
          context: { [EVENT_CONTEXT_KEY]: { hops: 3, correlationId: "c-9" } },
        }),
      ).toEqual({ origin: "user:u1", hops: 3, correlationId: "c-9" });
      expect(ResolveEventContext({ req: { locale: "it" } }).locale).toBe("it");
      expect(ResolveEventContext({ req: { locale: "*" } }).locale).toBe("all");
      expect(ResolveEventContext({})).toEqual({
        origin: "anonymous",
        hops: 0,
        correlationId: undefined,
      });
    });
  });

  describe("envelope", () => {
    it("is a CloudEvent with the v1 payload under data", () => {
      const now = new Date("2026-12-14T10:00:00.000Z");
      const data = { hook: { envKey: "HOOKSURL_STORIES_AFTERCHANGE" } };
      const envelope = BuildEnvelope({
        type: "HOOKSURL_STORIES_AFTERCHANGE",
        data,
        subject: "stories/doc-1",
        context: { origin: "user:u1", hops: 1 },
        tenant: "acme",
        environment: "prod",
        now,
      });
      expect(envelope).toEqual({
        specversion: "1.0",
        id: expect.stringMatching(/^[0-9A-Z]{26}$/),
        source: "mzinga/acme/prod",
        type: "HOOKSURL_STORIES_AFTERCHANGE",
        subject: "stories/doc-1",
        time: "2026-12-14T10:00:00.000Z",
        datacontenttype: "application/json",
        tenant: "acme",
        origin: "user:u1",
        hops: 1,
        correlationid: envelope.id,
        schemaversion: "2",
        data,
      });
      expect(envelope.data).toBe(data);
    });

    it("has the language that was saved, when it is known", () => {
      const build = (locale?: string) =>
        BuildEnvelope({
          type: "X",
          data: {},
          context: { origin: "system", hops: 0, locale },
        });
      expect(build("it").locale).toBe("it");
      expect(build()).not.toHaveProperty("locale");
    });

    it("builds the subject from the first document with an id", () => {
      expect(EventSubject("stories", { doc: { id: "a" } })).toBe("stories/a");
      expect(EventSubject("stories", { originalDoc: { id: 7 } })).toBe(
        "stories/7",
      );
      expect(EventSubject("stories", { data: { title: "x" } })).toBeUndefined();
    });
  });

  describe("envelope version of subscriptions", () => {
    it("reads stored subscriptions as v1 for anything but 2", () => {
      expect(
        [undefined, null, "", "1", 1, "3", "v2"].map(ParseEnvelopeVersion),
      ).toEqual([1, 1, 1, 1, 1, 1, 1]);
      expect([2, "2", " 2 "].map(ParseEnvelopeVersion)).toEqual([2, 2, 2]);
    });

    it("reads HOOKS_ENVELOPE_VERSION as v2 for anything but 1", () => {
      expect(
        [undefined, null, "", "2", 2, "3", "v1"].map(ParseEnvEnvelopeVersion),
      ).toEqual([2, 2, 2, 2, 2, 2, 2]);
      expect([1, "1", " 1 "].map(ParseEnvEnvelopeVersion)).toEqual([1, 1, 1]);
    });

    it("puts env subscriptions on v2 unless HOOKS_ENVELOPE_VERSION=1", () => {
      const registry = new WebHookRegistry();
      registry.LoadFromEnv({ HOOKSURL_STORIES_AFTERCHANGE: "rabbitmq" });
      expect(
        registry.Get("HOOKSURL_STORIES_AFTERCHANGE")[0].envelopeVersion,
      ).toBe(2);
      registry.LoadFromEnv({
        HOOKSURL_STORIES_AFTERCHANGE: "rabbitmq",
        HOOKS_ENVELOPE_VERSION: "2",
      });
      expect(
        registry.Get("HOOKSURL_STORIES_AFTERCHANGE")[0].envelopeVersion,
      ).toBe(2);
      registry.LoadFromEnv({
        HOOKSURL_STORIES_AFTERCHANGE: "rabbitmq",
        HOOKS_ENVELOPE_VERSION: "1",
      });
      expect(
        registry.Get("HOOKSURL_STORIES_AFTERCHANGE")[0].envelopeVersion,
      ).toBe(1);
    });

    it("reads stored subscriptions without the field as v1", () => {
      const registry = new WebHookRegistry();
      registry.SetSubscriptionDocuments([
        rabbitSubscription({ id: "old", envelopeVersion: undefined }),
        rabbitSubscription({
          id: "new",
          events: ["afterDelete"],
          envelopeVersion: "2",
        }),
      ]);
      expect(
        registry.Get("HOOKSURL_STORIES_AFTERCHANGE")[0].envelopeVersion,
      ).toBe(1);
      expect(
        registry.Get("HOOKSURL_STORIES_AFTERDELETE")[0].envelopeVersion,
      ).toBe(2);
    });

    it("delivers v1 and v2 to the same target separately, and each once (env on v1 with HOOKS_ENVELOPE_VERSION=1)", () => {
      const registry = new WebHookRegistry();
      registry.LoadFromEnv({
        HOOKSURL_STORIES_AFTERCHANGE: "rabbitmq,RABBITMQ",
        HOOKS_ENVELOPE_VERSION: "1",
      });
      registry.SetSubscriptionDocuments([
        rabbitSubscription({ id: "a", envelopeVersion: "2" }),
      ]);
      expect(
        registry
          .Get("HOOKSURL_STORIES_AFTERCHANGE")
          .map((s) => [s.source, s.envelopeVersion]),
      ).toEqual([
        ["env", 1],
        ["subscription", 2],
      ]);
    });
  });

  describe("dispatch", () => {
    const send = jest.fn<Fn>(() => Promise.resolve());
    const exchangeDeclare = jest.fn<Fn>(() => Promise.resolve());
    const fetchMock = jest.fn<Fn>(() =>
      Promise.resolve({ ok: true, status: 200, statusText: "OK" }),
    );
    const logger = MZingaLogger.Instance as unknown as {
      warn: jest.Mock;
    };

    beforeAll(async () => {
      (Connection as unknown as jest.Mock).mockImplementation(() => ({
        ready: true,
        on: jest.fn(),
        exchangeDeclare,
        exchangeBind: jest.fn<Fn>(() => Promise.resolve()),
        createPublisher: jest.fn(() => ({ send, close: jest.fn() })),
        close: jest.fn(),
      }));
      await messageBusService.connect("amqp://localhost:5672");
    });

    beforeEach(() => {
      global.fetch = fetchMock as unknown as typeof fetch;
    });

    const webHooksWith = (
      env: Record<string, unknown>,
      docs: EventSubscriptionDoc[] = [],
    ) => {
      const registry = new WebHookRegistry();
      const webHooks = new WebHooks({ ...BASE_ENV, ...env }, registry);
      registry.SetSubscriptionDocuments(docs);
      return webHooks;
    };

    const v2Rabbit = [rabbitSubscription({ envelopeVersion: "2" })];

    it("publishes env subscriptions to mzinga_events_v2 without HOOKS_ENVELOPE_VERSION", async () => {
      const hooks = webHooksWith({
        HOOKSURL_STORIES_AFTERCHANGE: "rabbitmq",
      }).AttachToCollection(collection()).hooks;
      await dispatcherOf(hooks.afterChange)(args());
      expect(send).toHaveBeenCalledTimes(1);
      const [options, body] = send.mock.calls[0] as [
        Record<string, unknown>,
        Buffer,
      ];
      expect(options).toMatchObject({
        exchange: "mzinga_events_v2",
        routingKey: "HOOKSURL_STORIES_AFTERCHANGE",
      });
      expect(JSON.parse(body.toString())).toMatchObject({
        specversion: "1.0",
        type: "HOOKSURL_STORIES_AFTERCHANGE",
        subject: "stories/doc-1",
      });
    });

    it("publishes v1 to mzinga_events and v2 to mzinga_events_v2 for the same key (env on v1 with HOOKS_ENVELOPE_VERSION=1)", async () => {
      const hooks = webHooksWith(
        {
          HOOKSURL_STORIES_AFTERCHANGE: "rabbitmq",
          HOOKS_ENVELOPE_VERSION: "1",
        },
        v2Rabbit,
      ).AttachToCollection(collection()).hooks;
      await dispatcherOf(hooks.afterChange)(
        args({ req: { user: { id: "u1", collection: "users" } } }),
      );
      expect(send).toHaveBeenCalledTimes(2);
      const [v1Call, v2Call] = send.mock.calls.sort((a) =>
        (a[0] as { exchange: string }).exchange === "mzinga_events" ? -1 : 1,
      );
      expect(v1Call[0]).toStrictEqual({
        exchange: "mzinga_events",
        routingKey: "HOOKSURL_STORIES_AFTERCHANGE",
        durable: true,
      });
      const [options, body] = v2Call as [Record<string, unknown>, Buffer];
      const envelope = JSON.parse(body.toString()) as EventEnvelope;
      expect(Buffer.isBuffer(body)).toBe(true);
      expect(options).toEqual({
        exchange: "mzinga_events_v2",
        routingKey: "HOOKSURL_STORIES_AFTERCHANGE",
        durable: true,
        contentType: CLOUDEVENTS_CONTENT_TYPE,
        messageId: envelope.id,
        correlationId: envelope.correlationid,
        type: "HOOKSURL_STORIES_AFTERCHANGE",
        timestamp: Math.floor(Date.parse(envelope.time) / 1000),
        headers: {
          "mzinga-tenant": "acme",
          "mzinga-origin": "user:u1",
          "mzinga-hops": 0,
        },
      });
      expect(envelope).toMatchObject({
        source: "mzinga/acme/test",
        subject: "stories/doc-1",
        origin: "user:u1",
        data: JSON.parse(JSON.stringify((v1Call[1] as { data: unknown }).data)),
      });
      // req and context never reach the payload.
      expect(JSON.stringify(envelope.data)).not.toContain("users");
    });

    it("declares mzinga_events_v2 once, on the first v2 publish", async () => {
      const hooks = webHooksWith({}, v2Rabbit).AttachToCollection(
        collection(),
      ).hooks;
      await dispatcherOf(hooks.afterChange)(args());
      await dispatcherOf(hooks.afterChange)(args());
      const v2Declarations = exchangeDeclare.mock.calls.filter(
        (c) => (c[0] as { exchange: string }).exchange === "mzinga_events_v2",
      );
      expect(v2Declarations.length).toBeLessThanOrEqual(1);
      expect(send).toHaveBeenCalledTimes(2);
    });

    it("keeps publishing v1 when the v2 exchange can't be declared (env on v1 with HOOKS_ENVELOPE_VERSION=1)", async () => {
      const failing = jest
        .spyOn(messageBusService, "publishEnvelope")
        .mockImplementation(() => Promise.reject(new Error("ACCESS_REFUSED")));
      const hooks = webHooksWith(
        {
          HOOKSURL_STORIES_AFTERCHANGE: "rabbitmq",
          HOOKS_ENVELOPE_VERSION: "1",
        },
        v2Rabbit,
      ).AttachToCollection(collection()).hooks;
      await expect(
        dispatcherOf(hooks.afterChange)(args()),
      ).resolves.toBeUndefined();
      expect(send).toHaveBeenCalledTimes(1);
      expect((send.mock.calls[0][0] as { exchange: string }).exchange).toBe(
        "mzinga_events",
      );
      failing.mockRestore();
    });

    it("POSTs v2 to HTTP targets as a structured CloudEvent", async () => {
      const hooks = webHooksWith({}, [
        rabbitSubscription({
          targetType: "http",
          url: "https://receiver.example/hook?token=secret",
          envelopeVersion: "2",
        }),
      ]).AttachToCollection(collection()).hooks;
      await dispatcherOf(hooks.afterChange)(args());
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [url, init] = fetchMock.mock.calls[0] as [
        string,
        { headers: object; body: string },
      ];
      expect(url).toBe("https://receiver.example/hook?token=secret");
      expect(init.headers).toEqual({
        "Content-Type": CLOUDEVENTS_CONTENT_TYPE,
      });
      expect(JSON.parse(init.body)).toMatchObject({
        specversion: "1.0",
        type: "HOOKSURL_STORIES_AFTERCHANGE",
      });
    });

    it("skips only v2 deliveries when the hop limit is reached (env on v1 with HOOKS_ENVELOPE_VERSION=1)", async () => {
      const hooks = webHooksWith(
        {
          HOOKSURL_STORIES_AFTERCHANGE: "rabbitmq",
          HOOKS_ENVELOPE_VERSION: "1",
          HOOKS_MAX_HOPS: "3",
        },
        v2Rabbit,
      ).AttachToCollection(collection()).hooks;
      await dispatcherOf(hooks.afterChange)(
        args({ context: { [EVENT_CONTEXT_KEY]: { hops: 3 } } }),
      );
      expect(send).toHaveBeenCalledTimes(1);
      expect((send.mock.calls[0][0] as { exchange: string }).exchange).toBe(
        "mzinga_events",
      );
      expect(logger.warn).toHaveBeenCalledWith(
        expect.stringContaining("hop limit reached"),
      );
    });

    it("uses one envelope id for all v2 deliveries of an event", async () => {
      const hooks = webHooksWith({}, [
        rabbitSubscription({ envelopeVersion: "2" }),
        rabbitSubscription({
          id: "sub-http",
          key: "stories-http",
          targetType: "http",
          url: "https://receiver.example/hook",
          envelopeVersion: "2",
        }),
      ]).AttachToCollection(collection()).hooks;
      await dispatcherOf(hooks.afterChange)(args());
      const rabbitId = JSON.parse(
        (send.mock.calls[0][1] as Buffer).toString(),
      ).id;
      const httpId = JSON.parse(
        (fetchMock.mock.calls[0][1] as { body: string }).body,
      ).id;
      expect(rabbitId).toBe(httpId);
    });
  });
});
