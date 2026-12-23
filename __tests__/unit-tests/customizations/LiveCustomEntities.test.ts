import { EventEmitter } from "events";
import { CustomEntitiesSync } from "../../../src/customizations/CustomEntitiesSync";
import {
  DropUnknownRelationships,
  IsLiveRegistrationEnabled,
  OrderByReferences,
  SetCustomEntityTransforms,
  SplitCustomEntities,
} from "../../../src/customizations/LiveCustomEntities";
import { CollectionCatalog } from "../../../src/utils/CollectionCatalog";

const rel = (name: string, relationTo: string | string[]) =>
  ({ name, type: "relationship", relationTo }) as any;
const text = (name: string) => ({ name, type: "text" }) as any;
const def = (slug: string, fields: any[] = [text("title")], extra = {}) =>
  ({ slug, fields, ...extra }) as any;

describe("IsLiveRegistrationEnabled", () => {
  it("is on unless the flag says false", () => {
    expect(IsLiveRegistrationEnabled({})).toBe(true);
    expect(
      IsLiveRegistrationEnabled({ CUSTOM_ENTITIES_LIVE_REGISTRATION: "true" }),
    ).toBe(true);
    expect(
      IsLiveRegistrationEnabled({ CUSTOM_ENTITIES_LIVE_REGISTRATION: "false" }),
    ).toBe(false);
    expect(
      IsLiveRegistrationEnabled({ CUSTOM_ENTITIES_LIVE_REGISTRATION: " 0 " }),
    ).toBe(false);
  });
});

describe("SplitCustomEntities", () => {
  it("keeps restart-bound definitions and what they reference in the startup config", () => {
    const definitions = [
      def("books"),
      def("authors"),
      def("members", [rel("favourite", "genres")], { auth: true }),
      def("genres", [rel("parent", "categories")]),
      def("categories"),
      def("scans", [], { upload: true }),
      def("users-ext", [], {
        extends: { collection: "users", fields: [rel("team", "teams")] },
      }),
      def("teams"),
      { extends: { collection: "forms" } } as any,
    ];
    const { startup, live } = SplitCustomEntities(definitions);
    expect(live.map((d) => d.slug).sort()).toEqual(["authors", "books"]);
    expect(startup.map((d) => d.slug ?? "(no slug)").sort()).toEqual(
      [
        "(no slug)",
        "categories",
        "genres",
        "members",
        "scans",
        "teams",
        "users-ext",
      ].sort(),
    );
  });

  it("puts everything live when nothing needs a restart", () => {
    const { startup, live } = SplitCustomEntities([
      def("a"),
      def("b", [rel("a", "a")]),
    ]);
    expect(startup).toEqual([]);
    expect(live).toHaveLength(2);
  });
});

describe("OrderByReferences", () => {
  it("places referenced definitions first", () => {
    const ordered = OrderByReferences([
      def("c", [rel("b", "b")]),
      def("b", [{ name: "items", type: "array", fields: [rel("a", "a")] }]),
      def("a", [rel("self", "a")]),
    ]);
    expect(ordered.map((d) => d.slug)).toEqual(["a", "b", "c"]);
  });

  it("keeps every definition of a cycle", () => {
    const ordered = OrderByReferences([
      def("x", [rel("y", "y")]),
      def("y", [rel("x", "x")]),
    ]);
    expect(ordered.map((d) => d.slug).sort()).toEqual(["x", "y"]);
  });
});

describe("DropUnknownRelationships", () => {
  it("drops fields that point only to unknown collections and trims polymorphic ones", () => {
    const fields = [
      text("title"),
      rel("gone", "missing"),
      rel("poly", ["users", "missing2"]),
      {
        name: "group",
        type: "group",
        fields: [rel("nested", "missing3"), text("keep")],
      },
      {
        type: "tabs",
        tabs: [{ label: "t", fields: [rel("tabbed", "users")] }],
      },
    ] as any[];
    const { fields: result, missing } = DropUnknownRelationships(
      fields,
      new Set(["users"]),
    );
    expect(result.map((f: any) => f.name ?? f.type)).toEqual([
      "title",
      "poly",
      "group",
      "tabs",
    ]);
    expect((result[1] as any).relationTo).toEqual(["users"]);
    expect((result[2] as any).fields.map((f: any) => f.name)).toEqual(["keep"]);
    expect((result[3] as any).tabs[0].fields).toHaveLength(1);
    expect(Array.from(missing).sort()).toEqual([
      "missing",
      "missing2",
      "missing3",
    ]);
    // The input isn't changed.
    expect((fields[2] as any).relationTo).toEqual(["users", "missing2"]);
  });
});

/** Registry with the core's contract: synchronous events, errors on bad calls. */
class FakeRegistry extends EventEmitter {
  live = new Set<string>();
  calls: string[] = [];
  failNext: Record<string, Error> = {};
  constructor(private payload: any) {
    super();
  }
  get liveSlugs() {
    return Array.from(this.live);
  }
  private check(collection: any) {
    if (this.failNext[collection.slug]) {
      const error = this.failNext[collection.slug];
      delete this.failNext[collection.slug];
      throw error;
    }
    const references =
      JSON.stringify(collection.fields).match(/"relationTo":"([^"]+)"/g) || [];
    for (const r of references) {
      const slug = r.split(":")[1].replace(/"/g, "");
      if (!this.payload.collections[slug] && slug !== collection.slug) {
        throw new Error(`unknown relationTo ${slug}`);
      }
    }
  }
  async register(collection: any) {
    this.check(collection);
    const sanitized = { ...collection, sanitized: true };
    this.payload.collections[collection.slug] = { config: sanitized };
    this.live.add(collection.slug);
    this.calls.push(`register ${collection.slug}`);
    this.emit("registered", sanitized);
    return sanitized;
  }
  async update(collection: any) {
    if (!this.live.has(collection.slug)) throw new Error("not live");
    this.check(collection);
    const sanitized = { ...collection, sanitized: true };
    this.payload.collections[collection.slug] = { config: sanitized };
    this.calls.push(`update ${collection.slug}`);
    this.emit("updated", sanitized);
    return sanitized;
  }
  async unregister(slug: string) {
    if (!this.live.has(slug)) throw new Error("not live");
    const referencedBy = Object.values(this.payload.collections).filter(
      (c: any) =>
        c.config.slug !== slug &&
        JSON.stringify(c.config.fields || []).includes(
          `"relationTo":"${slug}"`,
        ),
    );
    if (referencedBy.length) throw new Error(`${slug} is referenced`);
    delete this.payload.collections[slug];
    this.live.delete(slug);
    this.calls.push(`unregister ${slug}`);
    this.emit("unregistered", slug);
  }
}

describe("CustomEntitiesSync", () => {
  let definitions: any[];
  let payload: any;
  let registry: FakeRegistry;
  let sync: CustomEntitiesSync;
  const attach = jest.fn();

  beforeEach(() => {
    attach.mockReset();
    SetCustomEntityTransforms({
      transform: (_config, definition) =>
        ({ ...definition, transformed: true }) as any,
      attach: (collection) =>
        attach(collection.slug, (collection as any).sanitized),
    });
    definitions = [];
    payload = {
      collections: { users: { config: { slug: "users" } } },
      config: { collections: [] },
      db: {},
      find: async () => ({ docs: [], totalDocs: definitions.length }),
    };
    registry = new FakeRegistry(payload);
    payload.collectionsRegistry = registry;
    sync = new CustomEntitiesSync({} as any, {
      intervalMs: 0,
      load: async () => JSON.parse(JSON.stringify(definitions)),
    });
  });

  afterEach(async () => {
    await sync.Stop();
  });

  it("registers plain definitions in dependency order and skips startup ones", async () => {
    payload.collections.members = { config: { slug: "members" } };
    payload.collections.scans = { config: { slug: "scans" } };
    definitions = [
      def("loans", [rel("book", "books"), rel("member", "members")]),
      def("books", [rel("owner", "users")]),
      def("members", [], { auth: true }),
      def("scans", [], { upload: true }),
    ];
    expect(sync.IsReady()).toBe(false);
    await sync.Start(payload);
    expect(sync.IsReady()).toBe(true);
    expect(registry.calls).toEqual(["register books", "register loans"]);
    expect(payload.collections.loans.config.transformed).toBe(true);
    // Attached on the sanitized collection, as after buildConfig.
    expect(attach).toHaveBeenCalledWith("books", true);
    expect(CollectionCatalog.IsCustomEntity("loans")).toBe(true);
    // scans was already there at the first load: not pending.
    expect(sync.PendingRestart()).toEqual([]);
  });

  it("updates changed definitions and unregisters removed ones", async () => {
    definitions = [def("a"), def("b", [rel("a", "a")])];
    await sync.Start(payload);
    registry.calls = [];
    definitions = [def("a", [text("title"), text("subtitle")])];
    await sync.Reconcile();
    expect(registry.calls).toEqual(["unregister b", "update a"]);
    expect(CollectionCatalog.IsCustomEntity("b")).toBe(false);
    expect(sync.AppliedSlugs()).toEqual(["a"]);
    // Nothing changed: nothing to do.
    registry.calls = [];
    await sync.Reconcile();
    expect(registry.calls).toEqual([]);
  });

  it("unregisters a referenced definition after the one that references it", async () => {
    definitions = [def("a"), def("b", [rel("a", "a")])];
    await sync.Start(payload);
    registry.calls = [];
    definitions = [];
    await sync.Reconcile();
    expect(registry.calls.sort()).toEqual(["unregister a", "unregister b"]);
    expect(sync.AppliedSlugs()).toEqual([]);
  });

  it("completes relationships inside a cycle with an update", async () => {
    definitions = [def("x", [rel("y", "y")]), def("y", [rel("x", "x")])];
    await sync.Start(payload);
    expect(registry.calls.filter((c) => c.startsWith("register"))).toHaveLength(
      2,
    );
    expect(registry.calls.filter((c) => c.startsWith("update"))).toHaveLength(
      1,
    );
    expect(payload.collections.x.config.fields.map((f: any) => f.name)).toEqual(
      ["y"],
    );
    expect(payload.collections.y.config.fields.map((f: any) => f.name)).toEqual(
      ["x"],
    );
  });

  it("knows a new collection as a custom entity while it is being registered", async () => {
    // Like core: the collection is listed first, "registered" comes after the database setup.
    const register = registry.register.bind(registry);
    const seen: boolean[] = [];
    registry.register = async (collection: any) => {
      payload.collections[collection.slug] = { config: collection };
      await new Promise((resolve) => setImmediate(resolve));
      seen.push(CollectionCatalog.IsCustomEntity(collection.slug));
      return register(collection);
    };
    definitions = [def("reviews")];
    await sync.Start(payload);
    expect(seen).toEqual([true]);
  });

  it("forgets a collection that couldn't be registered", async () => {
    definitions = [def("ratings")];
    registry.failNext.ratings = new Error("database down");
    await sync.Start(payload);
    // The passes of one reconcile stop when nothing changes: still not registered.
    expect(payload.collections.ratings).toBeUndefined();
    expect(CollectionCatalog.IsCustomEntity("ratings")).toBe(false);
    await sync.Reconcile();
    expect(CollectionCatalog.IsCustomEntity("ratings")).toBe(true);
  });

  it("retries a definition that failed on the next reconcile", async () => {
    definitions = [def("a")];
    registry.failNext.a = new Error("database down");
    await sync.Start(payload);
    expect(sync.AppliedSlugs()).toEqual([]);
    expect(sync.IsReady()).toBe(true);
    await sync.Reconcile();
    expect(sync.AppliedSlugs()).toEqual(["a"]);
  });

  it("reports restart-bound definitions added or changed since startup", async () => {
    payload.collections.members = { config: { slug: "members" } };
    definitions = [
      def("members", [], { auth: true }),
      def("ext", [], { extends: { collection: "users" } }),
    ];
    await sync.Start(payload);
    expect(sync.PendingRestart()).toEqual([]);
    definitions = [
      def("members", [text("nickname")], { auth: true }),
      def("ext", [], { extends: { collection: "users" } }),
      def("scans", [], { upload: true }),
    ];
    await sync.Reconcile();
    expect(sync.PendingRestart()).toEqual(["members", "scans"]);
    expect(registry.calls).toEqual([]);
  });

  it("doesn't report a restart-bound definition that failed to load at startup as served", async () => {
    // members is an auth definition but isn't in the running config.
    definitions = [def("members", [], { auth: true })];
    await sync.Start(payload);
    expect(sync.ServedDefinitions()).toEqual({});
    expect(sync.PendingRestart()).toEqual(["members"]);
  });

  it("keeps a live entity that becomes an auth definition until the restart", async () => {
    definitions = [def("a")];
    await sync.Start(payload);
    definitions = [def("a", [], { auth: true })];
    await sync.Reconcile();
    expect(registry.calls).toEqual(["register a"]);
    expect(payload.collections.a).toBeDefined();
    expect(sync.PendingRestart()).toEqual(["a"]);
  });

  it("doesn't take over a slug that already exists", async () => {
    definitions = [def("users")];
    await sync.Start(payload);
    expect(registry.calls).toEqual([]);
  });
});
