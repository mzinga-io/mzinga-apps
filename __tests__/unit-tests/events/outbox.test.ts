import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from "@jest/globals";
import type { CollectionConfig } from "mzinga/types";
import { OutboxRelay } from "../../../src/events/outbox/OutboxRelay";
import type {
  Deliver,
  RelayOptions,
} from "../../../src/events/outbox/OutboxRelay";
import {
  CreateDeliver,
  RelayOptionsFromEnv,
} from "../../../src/events/outbox/StartOutbox";
import { Outbox, OutboxStore } from "../../../src/events/outbox/OutboxStore";
import type {
  OutboxCollection,
  OutboxRecord,
  OutboxSession,
} from "../../../src/events/outbox/OutboxStore";
import {
  DISPATCHER_MARKER,
  WebHookRegistry,
  WebHooks,
} from "../../../src/hooks/WebHooks";
import { messageBusService } from "../../../src/messageBusService";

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

/** The MongoDB query operators the outbox uses, on plain records. */
const matches = (doc: OutboxRecord, filter: Record<string, unknown>): boolean =>
  Object.entries(filter).every(([key, condition]) => {
    const value = (doc as Record<string, unknown>)[key];
    if (key === "destinations") {
      const elem = (condition as { $elemMatch: Record<string, unknown> })
        .$elemMatch;
      return doc.destinations.some((d) =>
        Object.entries(elem).every(
          ([k, v]) => (d as Record<string, unknown>)[k] === v,
        ),
      );
    }
    if (
      condition &&
      typeof condition === "object" &&
      !(condition instanceof Date)
    ) {
      const c = condition as Record<string, unknown>;
      if ("$regex" in c)
        return new RegExp(String(c.$regex)).test(String(value ?? ""));
      if ("$lt" in c && !(String(value) < String(c.$lt))) return false;
      if ("$gte" in c && !((value as Date) >= (c.$gte as Date))) return false;
      if ("$lte" in c && !((value as Date) <= (c.$lte as Date))) return false;
      return true;
    }
    return value === condition;
  });

const sorted = (docs: OutboxRecord[], sort?: Record<string, 1 | -1>) => {
  if (!sort) return docs;
  const [[field, direction]] = Object.entries(sort);
  return [...docs].sort((a, b) => {
    const x = (a as Record<string, unknown>)[field] as string | Date;
    const y = (b as Record<string, unknown>)[field] as string | Date;
    return (x < y ? -1 : x > y ? 1 : 0) * direction;
  });
};

/** A session that buffers writes until commit, like a MongoDB transaction. */
class FakeSession implements OutboxSession {
  pending: OutboxRecord[] = [];
  open = true;
  constructor(private readonly target: FakeCollection) {}
  inTransaction() {
    return this.open;
  }
  commit() {
    this.target.docs.push(...this.pending);
    this.pending = [];
    this.open = false;
  }
  abort() {
    this.pending = [];
    this.open = false;
  }
}

type Listener = (arg?: unknown) => void;

/** Just enough of a MongoDB collection for the outbox queries. */
class FakeCollection implements OutboxCollection {
  docs: OutboxRecord[] = [];
  indexes: { keys: object; options: object }[] = [];
  listeners: Record<string, Listener[]> = {};
  failInsert: Error | null = null;
  /** The MongoDB 4.x driver wraps findOneAndUpdate results in `{ value }`. */
  wrapResults = true;

  async createIndex(keys: object, options: object) {
    this.indexes.push({ keys, options });
  }
  async insertOne(doc: OutboxRecord, options: { session?: FakeSession } = {}) {
    if (this.failInsert) throw this.failInsert;
    const copy = structuredClone(doc);
    if (options.session) options.session.pending.push(copy);
    else this.docs.push(copy);
  }
  async findOneAndUpdate(
    filter: { nextAttemptAt: { $lte: Date } },
    update: { $set: Partial<OutboxRecord> },
  ) {
    const now = filter.nextAttemptAt.$lte.getTime();
    const due = this.docs
      .filter(
        (d) =>
          d.status === "pending" &&
          d.nextAttemptAt.getTime() <= now &&
          (!d.lease || d.lease.until.getTime() <= now),
      )
      .sort((a, b) => a.nextAttemptAt.getTime() - b.nextAttemptAt.getTime());
    if (!due.length) return this.wrapResults ? { value: null } : null;
    Object.assign(due[0], structuredClone(update.$set));
    const result = structuredClone(due[0]);
    return this.wrapResults ? { value: result } : result;
  }
  async updateOne(
    filter: { eventId: string; "lease.owner"?: string },
    update: { $set: Partial<OutboxRecord>; $unset?: Record<string, ""> },
  ) {
    const doc = this.docs.find(
      (d) =>
        d.eventId === filter.eventId &&
        (!("lease.owner" in filter) ||
          d.lease?.owner === filter["lease.owner"]),
    );
    if (!doc) return { matchedCount: 0 };
    Object.assign(doc, structuredClone(update.$set));
    for (const key of Object.keys(update.$unset || {})) {
      delete (doc as Record<string, unknown>)[key];
    }
    return { matchedCount: 1 };
  }
  async countDocuments(filter: { status: string }) {
    return this.docs.filter((d) => d.status === filter.status).length;
  }
  async findOne(
    filter: Record<string, unknown>,
    options: { sort?: Record<string, 1 | -1> } = {},
  ) {
    const found = sorted(
      this.docs.filter((d) => matches(d, filter)),
      options.sort,
    );
    return found[0] ? structuredClone(found[0]) : null;
  }
  find(
    filter: Record<string, unknown>,
    options: { sort?: Record<string, 1 | -1>; limit?: number } = {},
  ) {
    const found = sorted(
      this.docs.filter((d) => matches(d, filter)),
      options.sort,
    ).slice(0, options.limit ?? Infinity);
    return { toArray: async () => structuredClone(found) };
  }
  async updateMany(
    filter: Record<string, unknown>,
    update: { $set: Record<string, unknown> },
    options: { arrayFilters?: Record<string, unknown>[] } = {},
  ) {
    let modifiedCount = 0;
    const condition = options.arrayFilters?.[0] || {};
    for (const doc of this.docs.filter((d) => matches(d, filter))) {
      modifiedCount++;
      for (const [path, value] of Object.entries(update.$set)) {
        const nested = /^destinations\.\$\[d\]\.(\w+)$/.exec(path);
        if (!nested) {
          (doc as Record<string, unknown>)[path] = value;
          continue;
        }
        for (const d of doc.destinations) {
          const ok = Object.entries(condition).every(
            ([k, v]) =>
              (d as Record<string, unknown>)[k.replace(/^d\./, "")] === v,
          );
          if (ok) (d as Record<string, unknown>)[nested[1]] = value;
        }
      }
    }
    return { modifiedCount };
  }
  watch() {
    return {
      on: (event: string, listener: Listener) => {
        (this.listeners[event] = this.listeners[event] || []).push(listener);
      },
      close: async () => undefined,
    };
  }
  emit(event: string) {
    for (const listener of this.listeners[event] || []) listener();
  }
}

const T0 = new Date("2026-12-14T10:00:00.000Z");

const clock = (start = T0) => {
  let time = start.getTime();
  return {
    now: () => new Date(time),
    advance: (ms: number) => {
      time += ms;
    },
  };
};

const OPTIONS: RelayOptions = {
  owner: "relay-a",
  leaseMs: 60_000,
  pollMs: 10_000,
  concurrency: 1,
  maxAttempts: 3,
  retryBaseMs: 1_000,
  retryMaxMs: 10_000,
  unavailableDelayMs: 5_000,
};

const record = (
  eventId: string,
  destinations = 1,
): Parameters<OutboxStore["Insert"]>[0] => ({
  eventId,
  type: "HOOKSURL_STORIES_AFTERCHANGE",
  subject: "stories/1",
  v2Body: JSON.stringify({ id: eventId }),
  destinations: Array.from({ length: destinations }, (_, index) => ({
    index,
    target: { type: "http" as const, url: `https://receiver.example/${index}` },
    envelopeVersion: 2 as const,
    source: "env" as const,
    status: "pending" as const,
    attempts: 0,
    nextAttemptAt: T0,
  })),
});

const ok: Deliver = async () => ({ ok: true, statusCode: 200 });

describe("OutboxStore", () => {
  let collection: FakeCollection;
  let time: ReturnType<typeof clock>;
  let store: OutboxStore;

  beforeEach(() => {
    collection = new FakeCollection();
    time = clock();
    store = new OutboxStore(() => collection, 7, time.now);
  });

  it("creates the unique, due-records and TTL indexes once", async () => {
    await store.EnsureIndexes();
    await store.EnsureIndexes();
    expect(collection.indexes).toEqual([
      {
        keys: { eventId: 1 },
        options: { name: "event_id_unique", unique: true },
      },
      {
        keys: { status: 1, nextAttemptAt: 1 },
        options: { name: "status_next_attempt" },
      },
      {
        keys: { expiresAt: 1 },
        options: { name: "expires_ttl", expireAfterSeconds: 0 },
      },
      {
        keys: { "destinations.subscriptionId": 1, eventId: -1 },
        options: { name: "subscription_event" },
      },
    ]);
  });

  it("inserts a pending record, due now, without a lease", async () => {
    await store.Insert(record("e1"));
    expect(collection.docs[0]).toMatchObject({
      eventId: "e1",
      status: "pending",
      nextAttemptAt: T0,
      createdAt: T0,
      lease: null,
    });
  });

  it("a rolled-back write leaves no record; a committed one does", async () => {
    const rolledBack = new FakeSession(collection);
    await store.Insert(record("e1"), rolledBack);
    rolledBack.abort();
    expect(collection.docs).toHaveLength(0);

    const committed = new FakeSession(collection);
    await store.Insert(record("e2"), committed);
    expect(collection.docs).toHaveLength(0);
    committed.commit();
    expect(collection.docs.map((d) => d.eventId)).toEqual(["e2"]);
  });

  it.each([
    ["{ value } results (driver 4)", true],
    ["plain results (driver 6)", false],
  ])("claims a due record with a lease, %s", async (_name, wrap) => {
    collection.wrapResults = wrap;
    await store.Insert(record("e1"));
    const claimed = await store.Claim("relay-a", 60_000);
    expect(claimed?.eventId).toBe("e1");
    expect(claimed?.lease).toEqual({
      owner: "relay-a",
      until: new Date(T0.getTime() + 60_000),
    });
  });

  it("never gives a leased record to a second relay until the lease expires", async () => {
    await store.Insert(record("e1"));
    expect(await store.Claim("relay-a", 60_000)).not.toBeNull();
    expect(await store.Claim("relay-b", 60_000)).toBeNull();
    time.advance(60_000);
    expect((await store.Claim("relay-b", 60_000))?.lease?.owner).toBe(
      "relay-b",
    );
  });

  it("does not claim a record before it is due", async () => {
    await store.Insert(record("e1"));
    collection.docs[0].nextAttemptAt = new Date(T0.getTime() + 1_000);
    expect(await store.Claim("relay-a", 60_000)).toBeNull();
  });

  it("marks a fully delivered record and sets its expiry", async () => {
    await store.Insert(record("e1"));
    const claimed = await store.Claim("relay-a", 60_000);
    const saved = await store.Save(claimed, "relay-a", [
      { ...claimed.destinations[0], status: "delivered" },
    ]);
    expect(saved).toBe(true);
    expect(collection.docs[0]).toMatchObject({
      status: "delivered",
      lease: null,
      expiresAt: new Date(T0.getTime() + 7 * 24 * 60 * 60 * 1000),
    });
  });

  it("keeps a record pending until its earliest retry, and dead ones without expiry", async () => {
    await store.Insert(record("e1", 3));
    const claimed = await store.Claim("relay-a", 60_000);
    const [a, b, c] = claimed.destinations;
    await store.Save(claimed, "relay-a", [
      { ...a, status: "delivered" },
      { ...b, nextAttemptAt: new Date(T0.getTime() + 4_000) },
      { ...c, nextAttemptAt: new Date(T0.getTime() + 2_000) },
    ]);
    expect(collection.docs[0].status).toBe("pending");
    expect(collection.docs[0].nextAttemptAt).toEqual(
      new Date(T0.getTime() + 2_000),
    );

    time.advance(4_000);
    const again = await store.Claim("relay-a", 60_000);
    await store.Save(again, "relay-a", [
      { ...a, status: "delivered" },
      { ...b, status: "dead" },
      { ...c, status: "delivered" },
    ]);
    expect(collection.docs[0].status).toBe("dead");
    expect(collection.docs[0].expiresAt).toBeUndefined();
  });

  it("drops the results of a relay that lost its lease", async () => {
    await store.Insert(record("e1"));
    const claimedByA = await store.Claim("relay-a", 60_000);
    time.advance(60_000);
    await store.Claim("relay-b", 60_000);
    expect(
      await store.Save(claimedByA, "relay-a", [
        { ...claimedByA.destinations[0], status: "delivered" },
      ]),
    ).toBe(false);
    expect(collection.docs[0].status).toBe("pending");
  });

  it("replays dead destinations from attempt zero", async () => {
    await store.Insert(record("e1", 2));
    const claimed = await store.Claim("relay-a", 60_000);
    const [a, b] = claimed.destinations;
    await store.Save(claimed, "relay-a", [
      { ...a, status: "delivered" },
      { ...b, status: "dead", attempts: 3 },
    ]);
    expect(await store.Replay("e1")).toBe(1);
    expect(collection.docs[0]).toMatchObject({
      status: "pending",
      lease: null,
    });
    expect(collection.docs[0].destinations[0].status).toBe("delivered");
    expect(collection.docs[0].destinations[1]).toMatchObject({
      status: "pending",
      attempts: 0,
    });
    expect(await store.Replay("e1")).toBe(0);
    expect(await store.Replay("missing")).toBe(0);
  });

  it("counts pending and dead records", async () => {
    await store.Insert(record("e1"));
    await store.Insert(record("e2"));
    collection.docs[1].status = "dead";
    time.advance(90_000);
    expect(await store.Stats()).toEqual({
      pending: 1,
      dead: 1,
      oldestPendingAgeSeconds: 90,
    });
  });
});

describe("OutboxRelay", () => {
  let collection: FakeCollection;
  let time: ReturnType<typeof clock>;
  let store: OutboxStore;

  beforeEach(() => {
    collection = new FakeCollection();
    time = clock();
    store = new OutboxStore(() => collection, 7, time.now);
  });

  const relay = (deliver: Deliver, options: Partial<RelayOptions> = {}) =>
    new OutboxRelay(
      store,
      deliver,
      { ...OPTIONS, ...options },
      time.now,
      () => 0.5,
    );

  it("delivers every destination once and marks the record delivered", async () => {
    await store.Insert(record("e1", 2));
    const deliver = jest.fn(ok);
    expect(await relay(deliver).RunOnce()).toBe(1);
    expect(deliver).toHaveBeenCalledTimes(2);
    expect(deliver.mock.calls[0][0].eventId).toBe("e1");
    expect(collection.docs[0].status).toBe("delivered");
    expect(collection.docs[0].destinations.map((d) => d.attempts)).toEqual([
      1, 1,
    ]);
    expect(await relay(deliver).RunOnce()).toBe(0);
  });

  it("retries only the failed destination, with exponential backoff", async () => {
    await store.Insert(record("e1", 2));
    const deliver = jest.fn<Deliver>(async (_record, destination) =>
      destination.index === 1
        ? { ok: false, error: "HTTP 503 Service Unavailable", statusCode: 503 }
        : { ok: true },
    );
    const r = relay(deliver);
    await r.RunOnce();
    expect(collection.docs[0].destinations[1]).toMatchObject({
      status: "pending",
      attempts: 1,
      lastStatusCode: 503,
      lastError: "HTTP 503 Service Unavailable",
      nextAttemptAt: new Date(T0.getTime() + 1_000),
    });
    expect(await r.RunOnce()).toBe(0);

    time.advance(1_000);
    deliver.mockClear();
    await r.RunOnce();
    expect(deliver).toHaveBeenCalledTimes(1);
    expect(deliver.mock.calls[0][1].index).toBe(1);
    expect(collection.docs[0].destinations[1].nextAttemptAt).toEqual(
      new Date(T0.getTime() + 1_000 + 2_000),
    );
  });

  it("marks a destination dead after the maximum attempts", async () => {
    await store.Insert(record("e1"));
    const r = relay(async () => ({ ok: false, error: "refused" }));
    for (let i = 0; i < 3; i++) {
      await r.RunOnce();
      time.advance(60_000);
    }
    expect(collection.docs[0].status).toBe("dead");
    expect(collection.docs[0].destinations[0]).toMatchObject({
      status: "dead",
      attempts: 3,
      lastError: "refused",
    });
  });

  it("does not use up an attempt when nothing could be sent", async () => {
    await store.Insert(record("e1"));
    await relay(async () => ({
      ok: false,
      error: "RabbitMQ not connected",
      attempted: false,
    })).RunOnce();
    expect(collection.docs[0].destinations[0]).toMatchObject({
      status: "pending",
      attempts: 0,
      nextAttemptAt: new Date(T0.getTime() + 5_000),
    });
  });

  it("treats a thrown error as a failed attempt", async () => {
    await store.Insert(record("e1"));
    await relay(async () => {
      throw new Error("socket hang up");
    }).RunOnce();
    expect(collection.docs[0].destinations[0]).toMatchObject({
      attempts: 1,
      lastError: "socket hang up",
    });
  });

  it("caps the backoff and adds jitter", () => {
    const fixed = relay(ok);
    expect(fixed.Backoff(1)).toBe(1_000);
    expect(fixed.Backoff(3)).toBe(4_000);
    expect(fixed.Backoff(20)).toBe(10_000);
    const low = new OutboxRelay(store, ok, OPTIONS, time.now, () => 0);
    const high = new OutboxRelay(store, ok, OPTIONS, time.now, () => 1);
    expect(low.Backoff(1)).toBe(800);
    expect(high.Backoff(1)).toBe(1_200);
  });

  it("two relays never deliver the same record twice", async () => {
    for (let i = 0; i < 20; i++) await store.Insert(record(`e${i}`));
    const delivered: string[] = [];
    const deliver: Deliver = async (r) => {
      delivered.push(r.eventId);
      await new Promise((resolve) => setImmediate(resolve));
      return { ok: true };
    };
    await Promise.all([
      relay(deliver, { owner: "relay-a", concurrency: 3 }).RunOnce(),
      relay(deliver, { owner: "relay-b", concurrency: 3 }).RunOnce(),
    ]);
    expect(delivered).toHaveLength(20);
    expect(new Set(delivered).size).toBe(20);
    expect(collection.docs.every((d) => d.status === "delivered")).toBe(true);
  });

  it("redelivers with the same eventId when a relay dies mid-delivery", async () => {
    await store.Insert(record("e1"));
    // relay-a claims the record and dies before saving.
    await store.Claim("relay-a", OPTIONS.leaseMs);
    const delivered: string[] = [];
    const b = relay(
      async (r) => {
        delivered.push(r.eventId);
        return { ok: true };
      },
      { owner: "relay-b" },
    );
    expect(await b.RunOnce()).toBe(0);
    time.advance(OPTIONS.leaseMs);
    expect(await b.RunOnce()).toBe(1);
    expect(delivered).toEqual(["e1"]);
    expect(collection.docs[0].status).toBe("delivered");
  });

  it("wakes on a change stream event instead of waiting for the poll", async () => {
    const delivered: string[] = [];
    const r = relay(async (rec) => {
      delivered.push(rec.eventId);
      return { ok: true };
    });
    r.Start();
    await new Promise((resolve) => setImmediate(resolve));
    await store.Insert(record("e1"));
    collection.emit("change");
    for (let i = 0; i < 20 && !delivered.length; i++) {
      await new Promise((resolve) => setImmediate(resolve));
    }
    await r.Stop();
    expect(delivered).toEqual(["e1"]);
  });
});

describe("relay delivery", () => {
  type Fn = (...args: unknown[]) => Promise<unknown>;
  const fetchMock = jest.fn<Fn>(() =>
    Promise.resolve({ ok: true, status: 202, statusText: "Accepted" }),
  );
  const deliver = CreateDeliver({}, fetchMock as unknown as typeof fetch);

  const outboxRecord = (
    target: OutboxRecord["destinations"][0]["target"],
    envelopeVersion: 1 | 2,
  ): OutboxRecord => ({
    eventId: "01JF0000000000000000000000",
    type: "HOOKSURL_STORIES_AFTERCHANGE",
    v2Body: '{"specversion":"1.0","id":"01JF0000000000000000000000"}',
    v1Body: '{"hook":{"envKey":"HOOKSURL_STORIES_AFTERCHANGE"}}',
    destinations: [
      {
        index: 0,
        target,
        envelopeVersion,
        source: "env",
        status: "pending",
        attempts: 0,
        nextAttemptAt: T0,
      },
    ],
    status: "pending",
    nextAttemptAt: T0,
    createdAt: T0,
    updatedAt: T0,
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("POSTs the stored v2 body as a CloudEvent, with a timeout", async () => {
    const r = outboxRecord(
      { type: "http", url: "https://receiver.example/hook" },
      2,
    );
    expect(await deliver(r, r.destinations[0])).toEqual({
      ok: true,
      statusCode: 202,
    });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://receiver.example/hook");
    expect(init.method).toBe("POST");
    expect(init.headers).toStrictEqual({
      "Content-Type": "application/cloudevents+json",
    });
    expect(init.body).toBe(r.v2Body);
    expect(init.signal).toBeDefined();
  });

  it("POSTs the stored v1 body with the v1 headers", async () => {
    const r = outboxRecord(
      { type: "http", url: "https://receiver.example/hook" },
      1,
    );
    await deliver(r, r.destinations[0]);
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(init.headers).toStrictEqual({ "Content-Type": "application/json" });
    expect(init.body).toBe(r.v1Body);
  });

  it("reports a non-2xx response with its status code", async () => {
    fetchMock.mockResolvedValueOnce({
      ok: false,
      status: 500,
      statusText: "Internal Server Error",
    });
    const r = outboxRecord(
      { type: "http", url: "https://receiver.example/hook" },
      2,
    );
    expect(await deliver(r, r.destinations[0])).toEqual({
      ok: false,
      statusCode: 500,
      error: "HTTP 500 Internal Server Error",
    });
  });

  it("does not count an attempt while RabbitMQ is not connected", async () => {
    jest.spyOn(messageBusService, "isConnected").mockReturnValue(false);
    const r = outboxRecord({ type: "rabbitmq" }, 2);
    expect(await deliver(r, r.destinations[0])).toMatchObject({
      ok: false,
      attempted: false,
    });
  });

  it("publishes v2 and v1 to RabbitMQ with publisher confirms", async () => {
    jest.spyOn(messageBusService, "isConnected").mockReturnValue(true);
    const v2 = jest
      .spyOn(messageBusService, "publishEnvelopeConfirmed")
      .mockResolvedValue(undefined);
    const v1 = jest
      .spyOn(messageBusService, "publishEventConfirmed")
      .mockResolvedValue(undefined);
    const r2 = outboxRecord({ type: "rabbitmq" }, 2);
    await deliver(r2, r2.destinations[0]);
    expect(v2).toHaveBeenCalledWith(JSON.parse(r2.v2Body));
    const r1 = outboxRecord({ type: "rabbitmq" }, 1);
    await deliver(r1, r1.destinations[0]);
    expect(v1).toHaveBeenCalledWith({
      type: "HOOKSURL_STORIES_AFTERCHANGE",
      data: JSON.parse(r1.v1Body),
    });
  });

  it("reads the relay options from the environment, with limits", () => {
    expect(
      RelayOptionsFromEnv(
        {
          OUTBOX_RELAY_CONCURRENCY: "500",
          OUTBOX_MAX_ATTEMPTS: "5",
          OUTBOX_POLL_MS: "x",
        },
        "me",
      ),
    ).toMatchObject({
      owner: "me",
      concurrency: 32,
      maxAttempts: 5,
      pollMs: 1_000,
    });
  });
});

describe("dispatcher with the outbox", () => {
  type Hook = ((args?: object) => Promise<unknown>) & {
    [DISPATCHER_MARKER]?: string;
  };
  type Fn = (...args: unknown[]) => Promise<unknown>;
  const fetchMock = jest.fn<Fn>(() =>
    Promise.resolve({ ok: true, status: 200, statusText: "OK" }),
  );
  let collection: FakeCollection;

  const collectionConfig = (): CollectionConfig => ({
    slug: "stories",
    fields: [{ name: "title", type: "text" }],
  });
  const afterChange = (env: Record<string, unknown>): Hook => {
    const hooks = new WebHooks(env, new WebHookRegistry()).AttachToCollection(
      collectionConfig(),
    ).hooks;
    return ([] as Hook[])
      .concat(hooks.afterChange as Hook[])
      .find((fn) => fn?.[DISPATCHER_MARKER]) as Hook;
  };
  const args = {
    doc: { id: "1", title: "Hello" },
    previousDoc: { id: "1", title: "Hi" },
    operation: "update",
  };

  beforeEach(() => {
    collection = new FakeCollection();
    Outbox.store = new OutboxStore(() => collection);
    global.fetch = fetchMock as unknown as typeof fetch;
  });

  afterEach(() => {
    Outbox.store = null;
    jest.restoreAllMocks();
  });

  it("writes v2 deliveries to the outbox instead of sending them", async () => {
    const publish = jest.spyOn(messageBusService, "publishEnvelope");
    await afterChange({
      RABBITMQ_URL: "amqp://localhost",
      TENANT: "t",
      ENV: "e",
      HOOKS_ENVELOPE_VERSION: "2",
      HOOKSURL_STORIES_AFTERCHANGE: "rabbitmq,https://receiver.example/v2",
    })(args);
    expect(publish).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(collection.docs).toHaveLength(1);
    const [doc] = collection.docs;
    const envelope = JSON.parse(doc.v2Body);
    expect(doc.eventId).toBe(envelope.id);
    expect(doc.subject).toBe("stories/1");
    expect(doc.v1Body).toBeUndefined();
    expect(envelope.data.doc).toEqual(args.doc);
    expect(doc.destinations).toEqual([
      expect.objectContaining({
        index: 0,
        target: { type: "rabbitmq" },
        envelopeVersion: 2,
        status: "pending",
      }),
      expect.objectContaining({
        index: 1,
        target: { type: "http", url: "https://receiver.example/v2" },
        envelopeVersion: 2,
      }),
    ]);
  });

  it.each(["false", "0", "no", "OFF"])(
    "keeps v1 on the direct path with HOOKS_V1_VIA_OUTBOX=%s and writes nothing for it",
    async (value) => {
      await afterChange({
        HOOKS_ENVELOPE_VERSION: "1",
        HOOKS_V1_VIA_OUTBOX: value,
        HOOKSURL_STORIES_AFTERCHANGE: "https://receiver.example/v1",
      })(args);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(collection.docs).toHaveLength(0);
    },
  );

  it.each([
    ["by default", {}],
    ["with HOOKS_V1_VIA_OUTBOX=true", { HOOKS_V1_VIA_OUTBOX: "true" }],
  ])(
    "moves v1 to the outbox %s, storing the exact v1 body",
    async (_label, extra) => {
      await afterChange({
        ...extra,
        HOOKS_ENVELOPE_VERSION: "1",
        HOOKSURL_STORIES_AFTERCHANGE: "https://receiver.example/v1",
      })(args);
      expect(fetchMock).not.toHaveBeenCalled();
      const [doc] = collection.docs;
      expect(doc.v2Body).toBeUndefined();
      expect(doc.v1Body).toBe(
        JSON.stringify({
          hook: {
            envKey: "HOOKSURL_STORIES_AFTERCHANGE",
            key: "stories",
            type: "afterChange",
          },
          doc: args.doc,
          previousDoc: args.previousDoc,
          operation: "update",
        }),
      );
      expect(doc.destinations[0]).toMatchObject({ envelopeVersion: 1 });
    },
  );

  it("writes in the hook's transaction, so a rollback removes the event", async () => {
    const session = new FakeSession(collection);
    await afterChange({
      HOOKS_ENVELOPE_VERSION: "2",
      HOOKSURL_STORIES_AFTERCHANGE: "https://receiver.example/v2",
    })({
      ...args,
      req: {
        transactionID: Promise.resolve("tx-1"),
        payload: { db: { sessions: { "tx-1": session } } },
      },
    });
    expect(collection.docs).toHaveLength(0);
    expect(session.pending).toHaveLength(1);
    session.abort();
    expect(collection.docs).toHaveLength(0);
  });

  it("fails the change when the event can't be recorded in its transaction", async () => {
    collection.failInsert = new Error("WriteConflict");
    const session = new FakeSession(collection);
    await expect(
      afterChange({
        HOOKS_ENVELOPE_VERSION: "2",
        HOOKSURL_STORIES_AFTERCHANGE: "https://receiver.example/v2",
      })({
        ...args,
        req: {
          transactionID: "tx-1",
          payload: { db: { sessions: { "tx-1": session } } },
        },
      }),
    ).rejects.toThrow("WriteConflict");
  });

  it("only logs a failed insert outside a transaction", async () => {
    collection.failInsert = new Error("down");
    await expect(
      afterChange({
        HOOKS_ENVELOPE_VERSION: "2",
        HOOKSURL_STORIES_AFTERCHANGE: "https://receiver.example/v2",
      })(args),
    ).resolves.toBeUndefined();
  });

  it("ignores a session that is no longer in a transaction", async () => {
    const session = new FakeSession(collection);
    session.open = false;
    await afterChange({
      HOOKS_ENVELOPE_VERSION: "2",
      HOOKSURL_STORIES_AFTERCHANGE: "https://receiver.example/v2",
    })({
      ...args,
      req: {
        transactionID: "tx-1",
        payload: { db: { sessions: { "tx-1": session } } },
      },
    });
    expect(collection.docs).toHaveLength(1);
  });

  it("records nothing when the hop limit is reached or events are off", async () => {
    const env = {
      HOOKS_ENVELOPE_VERSION: "2",
      HOOKS_MAX_HOPS: "2",
      HOOKSURL_STORIES_AFTERCHANGE: "https://receiver.example/v2",
    };
    await afterChange(env)({ ...args, context: { mzingaEvent: { hops: 2 } } });
    await afterChange(env)({ ...args, context: { mzingaEventMode: "none" } });
    expect(collection.docs).toHaveLength(0);
  });

  it("skips RabbitMQ destinations when RABBITMQ_URL is not set", async () => {
    await afterChange({
      HOOKS_ENVELOPE_VERSION: "2",
      HOOKSURL_STORIES_AFTERCHANGE: "rabbitmq",
    })(args);
    expect(collection.docs).toHaveLength(0);
  });

  it("delivers directly when there is no outbox (build process)", async () => {
    Outbox.store = null;
    await afterChange({
      HOOKS_ENVELOPE_VERSION: "2",
      HOOKSURL_STORIES_AFTERCHANGE: "https://receiver.example/v2",
    })(args);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("delivery log, cancellation and scoped replay", () => {
  let collection: FakeCollection;
  let time: ReturnType<typeof clock>;
  let store: OutboxStore;

  const forSubscriptions = (
    eventId: string,
    ids: string[],
    subject = "orders/1",
  ): Parameters<OutboxStore["Insert"]>[0] => ({
    ...record(eventId, ids.length),
    subject,
    destinations: ids.map((id, index) => ({
      ...record(eventId).destinations[0],
      index,
      source: "subscription" as const,
      subscriptionId: id,
      subscriptionKey: `key-${id}`,
    })),
  });

  beforeEach(() => {
    collection = new FakeCollection();
    time = clock();
    store = new OutboxStore(() => collection, 7, time.now);
  });

  it("lists newest first with a cursor, by subscription, status and collection", async () => {
    await store.Insert(forSubscriptions("01A", ["s1"]));
    await store.Insert(forSubscriptions("01B", ["s1", "s2"], "stories/9"));
    await store.Insert(forSubscriptions("01C", ["s2"]));
    expect(
      (await store.List({ subscriptionId: "s1" }, 10)).map((r) => r.eventId),
    ).toEqual(["01B", "01A"]);
    expect((await store.List({}, 2)).map((r) => r.eventId)).toEqual([
      "01C",
      "01B",
    ]);
    expect(
      (await store.List({ cursor: "01B" }, 2)).map((r) => r.eventId),
    ).toEqual(["01A"]);
    expect(
      (await store.List({ collection: "stories" }, 10)).map((r) => r.eventId),
    ).toEqual(["01B"]);
    collection.docs[0].destinations[0].status = "dead";
    expect(
      (await store.List({ status: "dead" }, 10)).map((r) => r.eventId),
    ).toEqual(["01A"]);
    expect(await store.List({ since: new Date(T0.getTime() + 1) }, 10)).toEqual(
      [],
    );
  });

  it("cancels only the pending deliveries of one subscription", async () => {
    await store.Insert(forSubscriptions("01A", ["s1", "s2"]));
    await store.Insert(forSubscriptions("01B", ["s2"]));
    expect(await store.CancelForSubscription("s1")).toBe(1);
    expect(collection.docs[0].destinations.map((d) => d.status)).toEqual([
      "cancelled",
      "pending",
    ]);
    expect(collection.docs[1].destinations[0].status).toBe("pending");
  });

  it("finalises a record whose destinations were all cancelled", async () => {
    await store.Insert(forSubscriptions("01A", ["s1"]));
    await store.CancelForSubscription("s1");
    const deliver = jest.fn(ok);
    await new OutboxRelay(
      store,
      deliver,
      OPTIONS,
      time.now,
      () => 0.5,
    ).RunOnce();
    expect(deliver).not.toHaveBeenCalled();
    expect(collection.docs[0].status).toBe("cancelled");
    expect(collection.docs[0].expiresAt).toBeDefined();
  });

  it("replays one subscription's dead deliveries, or every destination with all", async () => {
    await store.Insert(forSubscriptions("01A", ["s1", "s2"]));
    for (const d of collection.docs[0].destinations) {
      d.status = "dead";
      d.attempts = 3;
    }
    collection.docs[0].status = "dead";
    expect(await store.ReplayForSubscription("s1")).toBe(1);
    expect(collection.docs[0].destinations.map((d) => d.status)).toEqual([
      "pending",
      "dead",
    ]);
    collection.docs[0].destinations[0].status = "delivered";
    expect(await store.Replay("01A", { all: true })).toBe(2);
    expect(collection.docs[0].destinations.map((d) => d.status)).toEqual([
      "pending",
      "pending",
    ]);
  });

  it("the relay cancels a destination whose subscription is gone, and records latency", async () => {
    await store.Insert(forSubscriptions("01A", ["s1"]));
    await new OutboxRelay(
      store,
      async () => ({
        ok: false,
        error: "Subscription disabled or deleted",
        cancelled: true,
      }),
      OPTIONS,
      time.now,
    ).RunOnce();
    expect(collection.docs[0].destinations[0]).toMatchObject({
      status: "cancelled",
      attempts: 0,
      lastError: "Subscription disabled or deleted",
    });
    expect(typeof collection.docs[0].destinations[0].lastLatencyMs).toBe(
      "number",
    );
    expect(collection.docs[0].status).toBe("cancelled");
  });

  it("delivery checks the subscription before sending", async () => {
    type Fn = (...args: unknown[]) => Promise<unknown>;
    const fetchMock = jest.fn<Fn>(async () => ({
      ok: true,
      status: 200,
      statusText: "OK",
    }));
    const lookup = {
      loaded: false,
      docs: {} as Record<string, { enabled?: boolean }>,
      HasSubscriptionDocuments() {
        return this.loaded;
      },
      GetSubscriptionDocument(id: string) {
        return this.docs[id] as never;
      },
    };
    const deliver = CreateDeliver(
      {},
      fetchMock as unknown as typeof fetch,
      lookup,
    );
    const doc = { ...(forSubscriptions("01A", ["s1"]) as OutboxRecord) };
    const destination = doc.destinations[0];
    expect(await deliver(doc, destination)).toMatchObject({
      ok: false,
      attempted: false,
    });
    lookup.loaded = true;
    expect(await deliver(doc, destination)).toMatchObject({
      ok: false,
      cancelled: true,
    });
    lookup.docs.s1 = { enabled: false };
    expect(await deliver(doc, destination)).toMatchObject({ cancelled: true });
    lookup.docs.s1 = { enabled: true };
    expect(await deliver(doc, destination)).toEqual({
      ok: true,
      statusCode: 200,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
