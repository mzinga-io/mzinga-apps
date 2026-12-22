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
import { EventEmitter } from "events";
import { CustomEntitiesSync } from "../../../src/customizations/CustomEntitiesSync";
import {
  StoredDefinitionHash,
  ToCollectionConfig,
} from "../../../src/customizations/DefinitionConfig";
import {
  DescribePendingRestart,
  PendingRestarts,
  StateOf,
  ToDefinitionVersion,
} from "../../../src/customizations/DefinitionStatus";
import { SetCustomEntityTransforms } from "../../../src/customizations/LiveCustomEntities";
import {
  AnnotateDefinition,
  ResetInstancesCache,
  RestartIfRequested,
} from "../../../src/customizations/RestartStatus";
import {
  listInstances,
  RestartDeps,
} from "../../../src/management/instancesEndpoints";
import {
  ADMIN_INSTANCES_COLLECTION,
  InstanceHeartbeat,
  LoadAliveInstances,
} from "../../../src/operations/InstanceHeartbeat";

const doc = (slug: string, json: Record<string, unknown> = {}, extra = {}) => ({
  id: `id-${slug}`,
  slug,
  _status: "published",
  jsonDefinition: {
    json: { slug, fields: [{ name: "title", type: "text" }], ...json },
  },
  ...extra,
});
const hashOf = (d: any) => ToDefinitionVersion(d).hash;

/** In-memory stand-in for the admin-instances MongoDB collection. */
class FakeInstances {
  docs = new Map<string, any>();
  indexes: any[] = [];
  async updateOne(filter: any, update: any) {
    this.docs.set(filter._id, {
      ...(this.docs.get(filter._id) || {}),
      _id: filter._id,
      ...update.$set,
    });
  }
  async deleteOne(filter: any) {
    this.docs.delete(filter._id);
  }
  find(filter: any) {
    const since = filter.heartbeatAt.$gte;
    return {
      toArray: async () =>
        Array.from(this.docs.values()).filter((d) => d.heartbeatAt >= since),
    };
  }
  async createIndex(keys: any, options: any) {
    this.indexes.push({ keys, options });
  }
}

const payloadWith = (instances: FakeInstances, definitions: any[] = []) =>
  ({
    db: {
      connection: {
        db: {
          collection: (name: string) =>
            name === ADMIN_INSTANCES_COLLECTION ? instances : null,
        },
      },
    },
    find: async () => ({ docs: definitions, totalDocs: definitions.length }),
  }) as any;

describe("definition status", () => {
  const books = doc("books");
  const members = doc("members", { auth: true });

  it("is applied when every instance serves the current version", () => {
    const v = ToDefinitionVersion(books);
    const served = { books: { hash: v.hash, live: true } };
    expect(StateOf(v, [{ definitions: served }, { definitions: served }])).toBe(
      "applied",
    );
    expect(StateOf(v, [{ definitions: served }, { definitions: {} }])).toBe(
      "pending",
    );
    expect(StateOf(v, [])).toBe("unknown");
  });

  it("needs a restart for auth definitions and for definitions in the startup config", () => {
    expect(StateOf(ToDefinitionVersion(members), [{ definitions: {} }])).toBe(
      "pendingRestart",
    );
    const v = ToDefinitionVersion(books);
    expect(
      StateOf(v, [{ definitions: { books: { hash: "old", live: false } } }]),
    ).toBe("pendingRestart");
  });

  it("lists added, changed and removed definitions that wait for a restart", () => {
    const users = doc("users-ext", { extends: { collection: "users" } });
    const versions = [members, users, books].map(ToDefinitionVersion);
    const instances = [
      {
        definitions: {
          "users-ext": { hash: "old", live: false },
          scans: { hash: "x", live: false },
          books: { hash: hashOf(books), live: true },
          gone: { hash: "y", live: true },
        },
      },
    ];
    expect(PendingRestarts(versions, instances)).toEqual([
      { slug: "members", change: "added" },
      { slug: "scans", change: "removed" },
      { slug: "users-ext", change: "changed", extends: "users" },
    ]);
  });

  it("says what waits for the restart, extensions and deletions included", () => {
    const [removed] = PendingRestarts(
      [],
      [{ definitions: { gone: { hash: "x", live: false, extends: "users" } } }],
    );
    expect(removed).toEqual({
      slug: "gone",
      change: "removed",
      extends: "users",
    });
    expect(DescribePendingRestart(removed)).toBe(
      "extension of users, its definition was deleted, still active until the restart",
    );
    expect(DescribePendingRestart({ slug: "scans", change: "removed" })).toBe(
      "collection, its definition was deleted, still served until the restart (its records stay in the database)",
    );
    expect(DescribePendingRestart({ slug: "a", change: "added" })).toBe(
      "new collection, not active yet",
    );
    expect(
      DescribePendingRestart({
        slug: "a",
        change: "changed",
        extends: "users",
      }),
    ).toBe("extension of users changed, the previous version is still active");
  });

  it("uses the same hash as the sync", async () => {
    const stored = doc("books", { labels: { singular: "Book" } });
    SetCustomEntityTransforms({
      transform: (_c, d) => ({ ...d }) as any,
      attach: () => undefined,
    });
    const payload: any = {
      collections: {},
      config: { collections: [] },
      db: {},
      find: async () => ({ docs: [], totalDocs: 0 }),
      collectionsRegistry: Object.assign(new EventEmitter(), {
        liveSlugs: [],
        register: async function (c: any) {
          payload.collections[c.slug] = { config: c };
          this.emit("registered", c);
          return c;
        },
      }),
    };
    const sync = new CustomEntitiesSync({} as any, {
      intervalMs: 0,
      load: async () =>
        [ToCollectionConfig(stored.jsonDefinition.json, "books")] as any,
    });
    await sync.Start(payload);
    expect(sync.ServedDefinitions().books).toEqual({
      hash: StoredDefinitionHash(stored.jsonDefinition.json, "books"),
      live: true,
    });
    await sync.Stop();
  });
});

describe("instance heartbeat", () => {
  it("records what the instance serves and leaves the list when stopped", async () => {
    const instances = new FakeInstances();
    const payload = payloadWith(instances);
    const heartbeat = new InstanceHeartbeat(
      () => ({ books: { hash: "h1", live: true } }),
      {
        intervalMs: 10_000,
        id: "pod-a",
        version: "2.0.0",
      },
    );
    await heartbeat.Start(payload);
    expect(instances.indexes[0]).toEqual({
      keys: { heartbeatAt: 1 },
      options: { expireAfterSeconds: 3600 },
    });
    const alive = await LoadAliveInstances(payload, 10_000);
    expect(alive.map((i) => [i._id, i.version, i.definitions])).toEqual([
      ["pod-a", "2.0.0", { books: { hash: "h1", live: true } }],
    ]);
    // Older than three intervals: not running any more.
    expect(
      await LoadAliveInstances(payload, 10_000, new Date(Date.now() + 31_000)),
    ).toEqual([]);
    await heartbeat.Stop();
    expect(instances.docs.size).toBe(0);
  });
});

describe("restart on write", () => {
  const user = { id: "u1", collection: "users", roles: ["admin"] };
  const audit = { collections: {}, create: async (args: any) => args.data };
  afterEach(() => {
    RestartDeps.env = () => process.env;
    RestartDeps.files = undefined;
    RestartDeps.request = undefined;
    ResetInstancesCache();
  });

  it("does nothing without restart=true", async () => {
    const result = await RestartIfRequested(
      { query: {} } as any,
      { slug: "a" },
      true,
    );
    expect(result.restart).toBeUndefined();
  });

  it("restarts only when the change needs it", async () => {
    const req: any = {
      query: { restart: "true" },
      user,
      payload: audit,
      context: {},
    };
    expect((await RestartIfRequested(req, {}, false)).restart).toEqual({
      started: false,
      reason: "not_needed",
    });
    RestartDeps.env = () => ({});
    expect((await RestartIfRequested(req, {}, true)).restart).toEqual({
      started: false,
      reason: "not_supported",
    });
    RestartDeps.env = () => ({
      KUBERNETES_SERVICE_HOST: "10.0.0.1",
      MZINGA_RESTART_DEPLOYMENTS: "mzinga-api",
    });
    RestartDeps.files = {
      existsSync: () => true,
      readFileSync: ((p: any) =>
        Buffer.from(
          String(p).endsWith("namespace") ? "tenant-a" : "token",
        )) as any,
    };
    RestartDeps.request = (async () => ({ status: 200, body: "{}" })) as any;
    const restart = (await RestartIfRequested(req, {}, true)).restart;
    expect(restart.started).toBe(true);
    expect(restart.operationId).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("annotates definitions with their status", async () => {
    const instances = new FakeInstances();
    const books = doc("books");
    await instances.updateOne(
      { _id: "pod-a" },
      {
        $set: {
          heartbeatAt: new Date(),
          startedAt: new Date(),
          definitions: { books: { hash: hashOf(books), live: true } },
        },
      },
    );
    const payload = payloadWith(instances);
    expect(await AnnotateDefinition(payload, { ...books })).toMatchObject({
      applyStatus: "applied",
      restartRequired: false,
    });
    expect(
      await AnnotateDefinition(payload, doc("members", { auth: true })),
    ).toMatchObject({
      applyStatus: "pendingRestart",
      restartRequired: true,
    });
    expect(
      await AnnotateDefinition(
        payload,
        doc("drafted", {}, { _status: "draft" }),
      ),
    ).toMatchObject({
      applyStatus: "draft",
      restartRequired: false,
    });
  });

  it("lists instances and pending restarts for admins", async () => {
    const instances = new FakeInstances();
    await instances.updateOne(
      { _id: "pod-a" },
      {
        $set: {
          heartbeatAt: new Date(),
          startedAt: new Date(),
          version: "2.0.0",
          definitions: {},
        },
      },
    );
    const payload = payloadWith(instances, [doc("members", { auth: true })]);
    const res: any = {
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
    RestartDeps.env = () => ({});
    await listInstances({ user, payload } as any, res);
    expect(res.statusCode).toBe(200);
    expect(res.body.instances.map((i: any) => i.id)).toEqual(["pod-a"]);
    expect(res.body.pendingRestart).toEqual([
      { slug: "members", change: "added" },
    ]);
    expect(res.body.restartSupported).toBe(false);
  });
});
