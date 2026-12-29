import {
  AddActivation,
  CheckDefinition,
} from "../../../src/collections/Pipelines";
import { OutboxRelay } from "../../../src/events/outbox/OutboxRelay";
import { Outbox } from "../../../src/events/outbox/OutboxStore";
import {
  PipelineEvents,
  WebHookRegistry,
  WebHooks,
} from "../../../src/hooks/WebHooks";
import {
  BuildFlows,
  FlowSync,
  SyncSettingsFromEnv,
} from "../../../src/pipelines/FlowSync";
import { EnsureKestraApiClient } from "../../../src/pipelines/KestraApiClient";
import { KestraClient, KestraError } from "../../../src/pipelines/KestraClient";
import {
  StartPipeline,
  WaitFor,
} from "../../../src/pipelines/PipelineDelivery";
import {
  ActivationOf,
  PipelineState,
} from "../../../src/pipelines/PipelineState";
import { ApiClientKeys } from "../../../src/utils/ApiClientKeys";

const NOW = new Date("2026-12-23T10:00:00.000Z");
const UPDATED = "2026-12-23T09:00:00.000Z";
const pipeline = (id: string, x: any = {}): any => ({
  id,
  name: id,
  enabled: true,
  updatedAt: UPDATED,
  trigger: {
    type: "event",
    collectionSlug: "contacts",
    operations: ["create"],
  },
  steps: [],
  publications: [{ blockType: "mzinga", collectionSlug: "copies" }],
  ...x,
});
const settings = {
  mzingaUrl: "http://mzinga-api:3000",
  apiKey: "mzk_0123456789abcdef",
  retentionDays: 30,
};
const env = {
  MZINGA_KESTRA_URL: "http://kestra:8080/",
  MZINGA_KESTRA_USERNAME: "a@example.com",
  MZINGA_KESTRA_PASSWORD: "p",
};

/** The few MongoDB calls that PipelineState makes. */
const memoryState = () => {
  const docs = new Map<string, any>();
  let writes = 0;
  const state = new PipelineState(() => ({
    find: ({ kind }: any) => ({
      toArray: async () =>
        [...docs.values()].filter((doc) => !kind || doc.kind === kind),
    }),
    updateOne: async (filter: any, { $set, $unset }: any) => {
      const old = docs.get(filter._id);
      if (filter.$or && old) {
        const [{ owner }, { until }] = filter.$or;
        if (old.owner !== owner && old.until > until.$lte) {
          throw Object.assign(new Error("duplicate"), { code: 11000 });
        }
      }
      writes++;
      const next = { ...old, ...$set, _id: filter._id };
      Object.keys($unset || {}).forEach((key) => delete next[key]);
      docs.set(filter._id, next);
      return { matchedCount: old ? 1 : 0, upsertedCount: old ? 0 : 1 };
    },
    deleteMany: async ({ kind, _id }: any) => {
      for (const doc of [...docs.values()]) {
        if (doc.kind === kind && !_id.$nin.includes(doc._id))
          docs.delete(doc._id);
      }
    },
    deleteOne: async ({ _id }: any) => docs.delete(_id),
  }));
  return { docs, state, writes: () => writes };
};

const syncWith = (pipelines: any[], kestra: any = {}) => {
  const index = ApiClientKeys.Index(settings.apiKey, "s");
  const payload: any = {
    secret: "s",
    find: jest.fn(async ({ collection }) => ({
      docs:
        collection === "pipelines"
          ? pipelines
          : collection === "api-clients"
            ? [{ id: "c1", keyIndex: index }]
            : [],
    })),
  };
  const client = {
    HasFlow: jest.fn(async () => true),
    Validate: jest.fn(async (flows: any[]) => flows.map(() => undefined)),
    Apply: jest.fn(async () => undefined),
    ...kestra,
  };
  const memory = memoryState();
  let now = NOW;
  const sync = new FlowSync(
    payload,
    client as any,
    settings,
    memory.state,
    () => now,
  );
  const activation = (p: any) => ActivationOf(p, memory.docs, now);
  return {
    ...memory,
    client,
    sync,
    activation,
    at: (ms: number) => (now = new Date(NOW.getTime() + ms)),
  };
};

describe("flow sync", () => {
  it("remembers for good which pipelines used an administration collection", async () => {
    const p = pipeline("a", {
      publications: [{ blockType: "mzinga", collectionSlug: "users" }],
    });
    const t = syncWith([p, pipeline("b")]);
    await t.sync.RunOnce();
    p.publications = [{ blockType: "mzinga", collectionSlug: "copies" }];
    p.updatedAt = new Date(NOW.getTime() + 1000).toISOString();
    t.at(1000);
    await t.sync.RunOnce();
    expect(t.client.Apply).toHaveBeenCalledTimes(4);
    expect(await t.state.AdminOnly()).toEqual(new Set(["a"]));
  });

  it("sends the pipelines and reports them as active or disabled", async () => {
    const on = pipeline("a");
    const off = pipeline("b", { enabled: false });
    const t = syncWith([on, off]);
    await t.sync.RunOnce();
    expect(
      t.client.Apply.mock.calls.map(([ns, flows]: any) => [
        ns,
        flows.map((f: any) => [f.id, f.disabled]),
      ]),
    ).toEqual([
      [
        "mzinga.pipelines",
        [
          ["a", false],
          ["b", true],
        ],
      ],
      [
        "mzinga.system",
        [
          ["cleanup", false],
          ["preview", false],
        ],
      ],
    ]);
    expect(t.activation(on).status).toBe("active");
    expect(t.activation(off).status).toBe("disabled");
    // Edited since: not active until it has been sent.
    expect(
      t.activation({ ...on, updatedAt: "2026-12-23T09:59:59.000Z" }).status,
    ).toBe("pending");
  });

  it("sends nothing when nothing changed, and everything when Kestra lost it", async () => {
    const t = syncWith([pipeline("a")]);
    await t.sync.RunOnce();
    t.at(30_000);
    await t.sync.RunOnce();
    expect(t.client.Apply).toHaveBeenCalledTimes(2);
    t.client.HasFlow.mockResolvedValueOnce(false);
    await t.sync.RunOnce();
    expect(t.client.Apply).toHaveBeenCalledTimes(4);
    t.at(6 * 60_000);
    await t.sync.RunOnce();
    expect(t.client.Apply).toHaveBeenCalledTimes(6);
  });

  it("leaves out a flow that Kestra refuses, and keeps saying why", async () => {
    const good = pipeline("a");
    const bad = pipeline("b");
    const t = syncWith([good, bad], {
      Validate: jest.fn(async () => [undefined, "Invalid type"]),
    });
    await t.sync.RunOnce();
    t.at(30_000);
    await t.sync.RunOnce();
    expect(
      (t.client.Apply.mock.calls[0] as any)[1].map((f: any) => f.id),
    ).toEqual(["a"]);
    expect(t.activation(good).status).toBe("active");
    expect(t.activation(bad)).toMatchObject({
      status: "error",
      message: expect.stringContaining("Invalid type"),
    });
  });

  it("says when Kestra doesn't answer, and when nobody checks", async () => {
    const p = pipeline("a");
    const t = syncWith([p]);
    await t.sync.RunOnce();
    t.client.HasFlow.mockRejectedValueOnce(
      new KestraError("Kestra doesn't answer: x"),
    );
    await t.sync.RunOnce();
    expect(t.activation(p)).toMatchObject({
      status: "pending",
      message: "Kestra doesn't answer: x",
    });
    await t.sync.RunOnce();
    expect(t.activation(p).status).toBe("active");
    t.at(4 * 60_000);
    expect(t.activation(p).status).toBe("pending");
  });

  it("works in one process at a time", async () => {
    const t = syncWith([pipeline("a")]);
    expect(await t.state.TakeLease("other", 90_000, NOW)).toBe(true);
    await t.sync.RunOnce();
    expect(t.client.Apply).not.toHaveBeenCalled();
    t.at(91_000);
    await t.sync.RunOnce();
    expect(t.client.Apply).toHaveBeenCalled();
  });

  it("forgets deleted pipelines", async () => {
    const list = [pipeline("a"), pipeline("b")];
    const t = syncWith(list);
    await t.sync.RunOnce();
    list.pop();
    await t.sync.RunOnce();
    expect([...t.docs.keys()].filter((k) => k.startsWith("flow:"))).toEqual([
      "flow:a",
    ]);
  });

  it("limits the pipelines that hold worker threads", () => {
    const { maxListeners } = SyncSettingsFromEnv({
      MZINGA_KESTRA_WORKER_THREADS: "12",
    });
    expect(maxListeners).toBe(2);
    expect(SyncSettingsFromEnv({}).maxListeners).toBeUndefined();
    const kafka = (id: string, enabled = true) =>
      pipeline(id, {
        enabled,
        trigger: { type: "kafka", topic: "t", credential: "k" },
      });
    const { states, flows } = BuildFlows(
      [kafka("a"), kafka("off", false), kafka("b"), kafka("c"), pipeline("d")],
      [
        {
          name: "k",
          type: "kafka",
          bootstrapServers: ["k:9092"],
          securityProtocol: "PLAINTEXT",
        } as any,
      ],
      { ...settings, maxListeners },
    );
    expect(flows.map((f) => f.id)).toEqual(["a", "off", "b", "d"]);
    expect(states.find((s) => s.status === "error")).toMatchObject({
      _id: "flow:c",
      message: expect.stringContaining("At most 2"),
    });
  });
});

describe("the API client of Kestra", () => {
  const payloadWith = (docs: any[]): any => ({
    secret: "s",
    find: jest.fn(async ({ where }) => {
      const [[field, { equals }]] = Object.entries<any>(where);
      return { docs: docs.filter((d) => d[field] === equals) };
    }),
    create: jest.fn(async ({ data }) => ({ id: "new", ...data })),
    update: jest.fn(),
  });
  const key = settings.apiKey;
  const index = ApiClientKeys.Index(key, "s");

  it("is created once, with the integration role and without the key", async () => {
    const payload = payloadWith([]);
    expect(await EnsureKestraApiClient(payload, key, {})).toEqual({
      clientId: "new",
      clientKeyIndex: index,
    });
    const { data } = payload.create.mock.calls[0][0];
    expect(data.roles).toEqual(["integration"]);
    expect(JSON.stringify(data)).not.toContain(key);
  });

  it("keeps a revoked key revoked, and takes a new one from the chart", async () => {
    const payload = payloadWith([{ id: "c1", keyIndex: null }]);
    await EnsureKestraApiClient(payload, key, {
      clientId: "c1",
      clientKeyIndex: index,
    });
    expect(payload.update).not.toHaveBeenCalled();
    await EnsureKestraApiClient(payload, key, {
      clientId: "c1",
      clientKeyIndex: "old",
    });
    expect(payload.update).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "c1",
        data: expect.objectContaining({ keyIndex: index }),
      }),
    );
  });

  it("never takes over a client that someone else made", async () => {
    const payload = payloadWith([
      {
        id: "x",
        name: "Kestra pipelines",
        keyIndex: "other",
        roles: ["admin"],
      },
    ]);
    await expect(EnsureKestraApiClient(payload, key, {})).rejects.toThrow(
      "rename it",
    );
    expect(payload.update).not.toHaveBeenCalled();
  });
});

describe("events of pipelines", () => {
  const key = "HOOKSURL_CONTACTS_AFTERCHANGE";
  const record = (x: any = {}): any => ({
    eventId: "E1",
    type: key,
    v2Body: '{"id":"E1"}',
    createdAt: NOW,
    destinations: [],
    ...x,
  });
  const destination: any = {
    target: { type: "pipeline" },
    subscriptionId: "a",
  };
  const lookup = (p?: any): any => ({
    HasPipelines: () => true,
    GetPipeline: () => p,
  });
  const answering = (status: number, body = "{}") =>
    jest.fn(async () => new Response(body, { status })) as any;

  it("listens only for what an enabled pipeline asks", () => {
    const events = (operations: string[], x = {}) =>
      PipelineEvents(
        pipeline("a", {
          trigger: { type: "event", collectionSlug: "contacts", operations },
          ...x,
        }),
      );
    expect(events(["update"])).toEqual([{ key, operations: ["update"] }]);
    expect(events(["delete"])).toEqual([
      { key: "HOOKSURL_CONTACTS_AFTERDELETE" },
    ]);
    expect(events(["create"], { enabled: false })).toEqual([]);
  });

  it("records an event only for the chosen operations", async () => {
    const registry = new WebHookRegistry();
    registry.SetPipelines([pipeline("a")]);
    const insert = jest.fn(async (r: any) => r);
    const before = Outbox.store;
    Outbox.store = { Insert: insert } as any;
    try {
      const dispatch = new WebHooks({}, registry).CreateDispatcher(
        "contacts",
        "afterChange",
      );
      await dispatch({ doc: { id: "1" }, operation: "update" });
      expect(insert).not.toHaveBeenCalled();
      await dispatch({ doc: { id: "1" }, operation: "create" });
    } finally {
      Outbox.store = before;
    }
    expect(insert.mock.calls[0][0].destinations).toMatchObject([
      {
        target: { type: "pipeline" },
        source: "pipeline",
        subscriptionId: "a",
        envelopeVersion: 2,
      },
    ]);
  });

  describe("languages and own changes", () => {
    const pipelines = {
      id: "c1",
      name: "Kestra pipelines",
      collection: "api-clients",
      roles: ["integration"],
    };
    const by = (user: unknown, requestedOrigin?: string) => ({
      user,
      context: { mzingaEvent: { requestedOrigin, hops: 1 } },
    });
    const started = async (
      trigger: object,
      req: object,
      hook = "afterChange",
      ids = ["a"],
    ) => {
      const registry = new WebHookRegistry();
      registry.SetPipelines(
        ids.map((id) =>
          pipeline(id, {
            trigger: {
              type: "event",
              collectionSlug: "contacts",
              operations: ["update", "delete"],
              ...trigger,
            },
          }),
        ),
      );
      const insert = jest.fn(async (r: any) => r);
      const before = Outbox.store;
      Outbox.store = { Insert: insert } as any;
      try {
        await new WebHooks({}, registry).CreateDispatcher(
          "contacts",
          hook,
        )({ doc: { id: "1" }, operation: "update", req } as any);
      } finally {
        Outbox.store = before;
      }
      return insert.mock.calls.flatMap(([r]) =>
        r.destinations.map((d: any) => d.subscriptionId),
      );
    };

    it.each([
      [["en"], "en", 1],
      [["en"], "it", 0],
      [["en", "it"], "it", 1],
      [[], "it", 1],
      [undefined, "it", 1],
      [null, "it", 1],
      [["en"], "all", 1],
      [["en"], "*", 1],
      [["en"], undefined, 1],
    ])(
      "with languages %j, saving %s starts %d",
      async (languages, locale, n) => {
        expect(await started({ languages }, { locale })).toHaveLength(n);
      },
    );

    it("counts deleting a record as a change of every language", async () => {
      expect(
        await started({ languages: ["en"] }, { locale: "it" }, "afterDelete"),
      ).toEqual(["a"]);
    });

    it("isn't started by its own changes, other pipelines are", async () => {
      const own = by(pipelines, "pipeline/a");
      expect(await started({}, own, "afterChange", ["a", "b", "aa"])).toEqual([
        "b",
        "aa",
      ]);
      expect(await started({}, own, "afterDelete")).toEqual([]);
      expect(await started({ ownChanges: true }, own)).toEqual(["a"]);
    });

    it("believes only integrations that they are a pipeline", async () => {
      for (const user of [
        { id: "u1", collection: "users" },
        { ...pipelines, roles: ["editor"] },
        // The name of an API client is free text.
        { ...pipelines, roles: [], name: "x:pipeline/a" },
        null,
      ]) {
        expect(await started({}, by(user, "pipeline/a"))).toEqual(["a"]);
      }
      expect(await started({}, by(pipelines))).toEqual(["a"]);
    });
  });

  it("starts the run with the exact event", async () => {
    const fetchFn = answering(200);
    expect(
      await StartPipeline(
        record(),
        destination,
        env,
        fetchFn,
        lookup(pipeline("a")),
        NOW,
      ),
    ).toEqual({ ok: true });
    const [url, init] = fetchFn.mock.calls[0];
    expect(url).toBe(
      "http://kestra:8080/api/v1/main/executions/mzinga.pipelines/a?labels=event%3AE1",
    );
    expect(init.body.get("event")).toBe('{"id":"E1"}');
  });

  it.each([401, 404, 500, 503])(
    "waits without using up attempts after %d",
    async (status) => {
      expect(
        await StartPipeline(
          record(),
          destination,
          env,
          answering(status),
          lookup(pipeline("a")),
          NOW,
        ),
      ).toMatchObject({
        ok: false,
        attempted: false,
        retryAfterMs: 5000,
      });
    },
  );

  it("counts an attempt when Kestra refuses the event itself", async () => {
    const result: any = await StartPipeline(
      record(),
      destination,
      env,
      answering(413, '{"detail":"too big"}'),
      lookup(pipeline("a")),
      NOW,
    );
    expect(result).toMatchObject({ ok: false, statusCode: 413 });
    expect(result.attempted).toBeUndefined();
    expect(result.error).toContain("too big");
  });

  it.each([
    ["deleted", undefined],
    ["disabled", pipeline("a", { enabled: false })],
    [
      "on another collection",
      pipeline("a", {
        trigger: { type: "event", collectionSlug: "x", operations: ["create"] },
      }),
    ],
  ])("drops the event of a pipeline that is %s", async (_, p) => {
    const fetchFn = answering(200);
    expect(
      await StartPipeline(record(), destination, env, fetchFn, lookup(p), NOW),
    ).toMatchObject({ cancelled: true });
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("tries old events less often", async () => {
    const after = (ms: number) => WaitFor(NOW, new Date(NOW.getTime() + ms));
    expect([after(0), after(60_000), after(86_400_000)]).toEqual([
      5_000, 15_000, 300_000,
    ]);
    const saved = jest.fn(async (...args: any[]) => Boolean(args));
    const relay = new OutboxRelay(
      { Save: saved } as any,
      async () => ({
        ok: false,
        error: "x",
        attempted: false,
        retryAfterMs: 15_000,
      }),
      { owner: "o", unavailableDelayMs: 5_000 } as any,
      () => NOW,
    );
    await relay.Process(
      record({
        destinations: [
          {
            ...destination,
            status: "pending",
            attempts: 0,
            nextAttemptAt: NOW,
          },
        ],
      }),
    );
    expect(saved.mock.calls[0][2][0]).toMatchObject({
      attempts: 0,
      nextAttemptAt: new Date(NOW.getTime() + 15_000),
    });
  });
});

describe("Kestra client", () => {
  it("needs all settings, and never shows the password", async () => {
    expect(
      KestraClient.FromEnv({ ...env, MZINGA_KESTRA_PASSWORD: "" }),
    ).toBeNull();
    const refused = KestraClient.FromEnv(
      env,
      (async () => new Response("no", { status: 401 })) as any,
    );
    await expect(refused.HasFlow("n", "f")).rejects.toMatchObject({
      status: 401,
      message: expect.not.stringContaining("no"),
    });
    const down = KestraClient.FromEnv(env, (async () => {
      throw Object.assign(new TypeError("fetch failed"), {
        cause: new Error("ECONNREFUSED"),
      });
    }) as any);
    await expect(down.HasFlow("n", "f")).rejects.toMatchObject({
      status: undefined,
      message: "Kestra doesn't answer: ECONNREFUSED",
    });
  });

  it("finds the problem of each flow", async () => {
    const client = KestraClient.FromEnv(env, (async () =>
      Response.json([{ index: 1, constraints: "bad" }, { index: 0 }])) as any);
    expect(await client.Validate([{ id: "a" }, { id: "b" }] as any)).toEqual([
      undefined,
      "bad",
    ]);
  });
});

describe("activation in the collection", () => {
  it("isn't part of what is saved", () => {
    const data: any = { name: "a", activation: { message: "{{ x }}" } };
    expect(CheckDefinition({ data } as any)).toEqual({ name: "a" });
  });

  it("is on the document itself, so that lists have it too", async () => {
    const doc = pipeline("a");
    await AddActivation({ doc, req: { payload: { db: {} } } } as any);
    expect(doc.activation).toBeDefined();
  });

  it("still shows the pipeline when the state can't be read", async () => {
    const req: any = { payload: { db: {} } };
    expect(
      await AddActivation({ doc: pipeline("a"), req } as any),
    ).toMatchObject({
      id: "a",
      activation: { status: "pending" },
    });
  });
});
