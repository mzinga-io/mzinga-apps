jest.mock("../../../src/components/fields/SigningSecretField", () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock("../../../src/components/fields/DeliveryLogField", () => ({
  __esModule: true,
  default: () => null,
}));
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from "@jest/globals";
import EventSubscriptions from "../../../src/collections/Admin/EventSubscriptions";
import { Outbox } from "../../../src/events/outbox/OutboxStore";
import type {
  OutboxRecord,
  OutboxStore,
} from "../../../src/events/outbox/OutboxStore";
import {
  deliveriesEndpoints,
  getDelivery,
  getDeliveryStats,
  listDeliveries,
  listSubscriptionDeliveries,
  replayDelivery,
  replaySubscriptionDeliveries,
} from "../../../src/management/deliveriesEndpoints";
import { OpenApiDocument } from "../../../src/management/openapi";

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
type Handler = (req: never, res: never) => Promise<void>;

const T0 = new Date("2026-12-14T10:00:00.000Z");
const outboxRecord = (): OutboxRecord => ({
  eventId: "01JF00000000000000000000AA",
  type: "HOOKSURL_ORDERS_AFTERCHANGE",
  subject: "orders/1",
  v2Body: JSON.stringify({
    id: "01JF00000000000000000000AA",
    data: { doc: { email: "a@example.com" } },
  }),
  destinations: [
    {
      index: 0,
      target: {
        type: "http",
        url: "https://user:pw@erp.example.com/hook?token=secret",
      },
      envelopeVersion: 2,
      source: "subscription",
      subscriptionId: "s1",
      subscriptionKey: "orders-to-erp",
      status: "dead",
      attempts: 12,
      nextAttemptAt: T0,
      lastStatusCode: 500,
      lastError: "HTTP 500",
      lastLatencyMs: 120,
    },
  ],
  status: "dead",
  nextAttemptAt: T0,
  createdAt: T0,
  updatedAt: T0,
});

const fakeStore = () => ({
  List: jest.fn<Fn>(async () => [outboxRecord()]),
  Get: jest.fn<Fn>(async (id) =>
    id === "01JF00000000000000000000AA" ? outboxRecord() : null,
  ),
  Stats: jest.fn<Fn>(async () => ({
    pending: 2,
    dead: 1,
    oldestPendingAgeSeconds: 30,
  })),
  Replay: jest.fn<Fn>(async () => 1),
  ReplayForSubscription: jest.fn<Fn>(async () => 3),
  CancelForSubscription: jest.fn<Fn>(async () => 1),
});

const fakeRes = () => {
  const res = {
    statusCode: 0,
    body: undefined as unknown,
    status(code: number) {
      res.statusCode = code;
      return res;
    },
    json(body: unknown) {
      res.body = body;
      return res;
    },
    set() {
      return res;
    },
  };
  return res;
};

const admin = { id: "u1", roles: ["admin"], collection: "users" };
const payload = {
  find: jest.fn<Fn>(async (args) => ({
    docs:
      (args as { where: { id: { equals: string } } }).where.id.equals === "s1"
        ? [{ id: "s1" }]
        : [],
  })),
};

const call = async (handler: Handler, req: Record<string, unknown> = {}) => {
  const res = fakeRes();
  await handler(
    {
      user: admin,
      payload,
      query: {},
      params: {},
      body: {},
      headers: {},
      ...req,
    } as never,
    res as never,
  );
  return { res, body: res.body as Record<string, unknown> };
};

describe("management API: deliveries", () => {
  let store: ReturnType<typeof fakeStore>;

  beforeEach(() => {
    store = fakeStore();
    Outbox.store = store as unknown as OutboxStore;
  });

  afterEach(() => {
    Outbox.store = null;
  });

  it("answers 503 without an outbox and 403 for non-admins", async () => {
    Outbox.store = null;
    expect((await call(listDeliveries)).res.statusCode).toBe(503);
    Outbox.store = store as unknown as OutboxStore;
    expect(
      (await call(listDeliveries, { user: { id: "x", roles: ["editor"] } })).res
        .statusCode,
    ).toBe(403);
  });

  it("lists a subscription's deliveries, flattened, without credentials", async () => {
    const { res, body } = await call(listSubscriptionDeliveries, {
      params: { id: "s1" },
      query: { status: "dead", since: "2026-12-01T00:00:00Z", limit: "1" },
    });
    expect(res.statusCode).toBe(200);
    expect(store.List.mock.calls[0]).toEqual([
      expect.objectContaining({
        subscriptionId: "s1",
        status: "dead",
        since: new Date("2026-12-01T00:00:00Z"),
      }),
      1,
    ]);
    expect(body.docs).toEqual([
      expect.objectContaining({
        eventId: "01JF00000000000000000000AA",
        subject: "orders/1",
        status: "dead",
        attempts: 12,
        lastStatusCode: 500,
        lastLatencyMs: 120,
        target: { type: "http", url: "https://erp.example.com/hook" },
      }),
    ]);
    expect(body.nextCursor).toBe("01JF00000000000000000000AA");
    expect(JSON.stringify(body)).not.toMatch(/secret|pw@|example\.com"\}\}/);
  });

  it("404 for an unknown subscription with no deliveries; 400 for bad filters", async () => {
    store.List.mockResolvedValueOnce([]);
    expect(
      (await call(listSubscriptionDeliveries, { params: { id: "zz" } })).res
        .statusCode,
    ).toBe(404);
    expect(
      (await call(listDeliveries, { query: { status: "lost" } })).res
        .statusCode,
    ).toBe(400);
    expect(
      (await call(listDeliveries, { query: { since: "yesterday" } })).res
        .statusCode,
    ).toBe(400);
  });

  it("lists across subscriptions and reports stats", async () => {
    const { body } = await call(listDeliveries, {
      query: { collection: "orders" },
    });
    expect(store.List.mock.calls[0][0]).toMatchObject({ collection: "orders" });
    expect(body.docs).toEqual([
      expect.objectContaining({
        eventId: "01JF00000000000000000000AA",
        status: "dead",
      }),
    ]);
    expect((await call(getDeliveryStats)).body).toEqual({
      pending: 2,
      dead: 1,
      oldestPendingAgeSeconds: 30,
    });
  });

  it("returns one event, with its body only on request", async () => {
    const plain = await call(getDelivery, {
      params: { eventId: "01JF00000000000000000000AA" },
    });
    expect(plain.body).not.toHaveProperty("body");
    const withBody = await call(getDelivery, {
      params: { eventId: "01JF00000000000000000000AA" },
      query: { include: "body" },
    });
    expect((withBody.body.body as { v2: { data: object } }).v2.data).toEqual({
      doc: { email: "a@example.com" },
    });
    expect(
      (await call(getDelivery, { params: { eventId: "nope" } })).res.statusCode,
    ).toBe(404);
  });

  it("replays an event and a subscription's dead deliveries", async () => {
    const one = await call(replayDelivery, {
      params: { eventId: "01JF00000000000000000000AA" },
      query: { all: "true" },
    });
    expect(store.Replay).toHaveBeenCalledWith("01JF00000000000000000000AA", {
      all: true,
    });
    expect(one.body).toEqual({
      eventId: "01JF00000000000000000000AA",
      replayed: 1,
    });
    const bulk = await call(replaySubscriptionDeliveries, {
      params: { id: "s1" },
      body: { since: "2026-12-14T00:00:00Z" },
    });
    expect(store.ReplayForSubscription).toHaveBeenCalledWith("s1", {
      since: new Date("2026-12-14T00:00:00Z"),
      until: undefined,
    });
    expect(bulk.body).toEqual({ subscriptionId: "s1", replayed: 3 });
    expect(
      (await call(replaySubscriptionDeliveries, { params: { id: "zz" } })).res
        .statusCode,
    ).toBe(404);
  });

  it("registers stats before :eventId and documents every route", () => {
    const paths = deliveriesEndpoints.map((e) => e.path);
    expect(paths.indexOf("/management/v1/deliveries/stats")).toBeLessThan(
      paths.indexOf("/management/v1/deliveries/:eventId"),
    );
    const spec = OpenApiDocument();
    for (const route of deliveriesEndpoints) {
      const path = route.path
        .replace("/management/v1", "")
        .replace(/:(\w+)/g, "{$1}");
      expect(spec.paths[path]?.[route.method]).toBeDefined();
    }
  });
});

describe("event-subscriptions: cancelling pending deliveries (ES5)", () => {
  let store: ReturnType<typeof fakeStore>;
  beforeEach(() => {
    store = fakeStore();
    Outbox.store = store as unknown as OutboxStore;
  });
  afterEach(() => {
    Outbox.store = null;
  });
  const afterChange = EventSubscriptions.hooks.afterChange[0] as (
    args: object,
  ) => Promise<unknown>;
  const afterDelete = EventSubscriptions.hooks.afterDelete[0] as (
    args: object,
  ) => Promise<unknown>;

  it("cancels when a subscription is disabled, not on other changes", async () => {
    await afterChange({
      doc: { id: "s1", enabled: true },
      previousDoc: { enabled: true },
    });
    expect(store.CancelForSubscription).not.toHaveBeenCalled();
    await afterChange({
      doc: { id: "s1", enabled: false },
      previousDoc: { enabled: true },
    });
    expect(store.CancelForSubscription).toHaveBeenCalledWith("s1");
  });

  it("cancels when a subscription is deleted, and never fails the delete", async () => {
    store.CancelForSubscription.mockRejectedValueOnce(new Error("down"));
    await expect(afterDelete({ doc: { id: "s1" } })).resolves.toEqual({
      id: "s1",
    });
    expect(store.CancelForSubscription).toHaveBeenCalledWith("s1");
  });
});
