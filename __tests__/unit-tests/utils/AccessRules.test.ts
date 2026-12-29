import { AccessRule, AccessRules, FindFilterProblem } from "../../../src/utils/AccessRules";
import { AccessRulesRegistry, ToAccessRule } from "../../../src/utils/AccessRulesRegistry";
import { ValidateAccessRule } from "../../../src/collections/AccessRules";
import { ConfigUtils } from "../../../src/utils";

const rule = (extra: Partial<AccessRule> = {}): AccessRule => ({
  key: "r1",
  collectionSlug: "stories",
  operation: "read",
  effect: "deny",
  ...extra,
});

const admin = { id: "a", roles: ["admin"] };
const editor = { id: "e", roles: ["editor"] };
const client = { id: "c", collection: "api-clients", roles: ["order-sync"] };
const call = (user?: any) => ({ req: { user } });

describe("utils", () => {
  describe("AccessRules", () => {
    describe("AppliesTo", () => {
      it("never restricts admins", () => {
        expect(AccessRules.AppliesTo(rule(), admin)).toBe(false);
        expect(AccessRules.AppliesTo(rule({ roles: ["editor"] }), { roles: ["admin", "editor"] })).toBe(false);
      });
      it("without roles, applies to everyone else, anonymous included", () => {
        expect(AccessRules.AppliesTo(rule(), editor)).toBe(true);
        expect(AccessRules.AppliesTo(rule(), client)).toBe(true);
        expect(AccessRules.AppliesTo(rule(), undefined)).toBe(true);
      });
      it("with roles, applies to holders, and to anonymous only when asked", () => {
        const r = rule({ roles: ["order-sync"] });
        expect(AccessRules.AppliesTo(r, client)).toBe(true);
        expect(AccessRules.AppliesTo(r, editor)).toBe(false);
        expect(AccessRules.AppliesTo(r, undefined)).toBe(false);
        expect(AccessRules.AppliesTo({ ...r, anonymous: true }, undefined)).toBe(true);
      });
      it("accepts populated role objects", () => {
        expect(AccessRules.AppliesTo(rule({ roles: [{ id: "editor" } as any] }), editor)).toBe(true);
      });
    });

    describe("Restrict", () => {
      const filter = (where: any) => rule({ effect: "filter", where });
      it("denies when any rule denies", () => {
        expect(AccessRules.Restrict(true, [filter({ a: { equals: 1 } }), rule()])).toBe(false);
      });
      it("turns true into the filter and ANDs queries", () => {
        const a = { a: { equals: 1 } };
        const b = { b: { equals: 2 } };
        expect(AccessRules.Restrict(true, [filter(a)])).toEqual(a);
        expect(AccessRules.Restrict(true, [filter(a), filter(b)])).toEqual({ and: [a, b] });
        expect(AccessRules.Restrict({ c: { equals: 3 } }, [filter(a)])).toEqual({
          and: [{ c: { equals: 3 } }, a],
        });
      });
      it("keeps false false and promises promises", async () => {
        expect(AccessRules.Restrict(false, [filter({ a: 1 })])).toBe(false);
        const result = AccessRules.Restrict(Promise.resolve(true), [filter({ a: 1 })]);
        expect(result).toBeInstanceOf(Promise);
        expect(await result).toEqual({ a: 1 });
      });
    });

    describe("Wrap", () => {
      it("returns the original result unchanged when no rule applies", () => {
        const where = { by: { equals: "x" } };
        const original = jest.fn(() => where);
        const wrapped = AccessRules.Wrap(original, "collection", () => []);
        expect(wrapped(call(editor))).toBe(where);
        expect(original).toHaveBeenCalledTimes(1);
        const sync = AccessRules.Wrap(() => true, "collection", () => []);
        expect(sync(call(editor))).toBe(true);
      });
      it("behaves like core when there was no function", () => {
        const collection = AccessRules.Wrap(undefined, "collection", () => []);
        expect(collection(call(editor))).toBe(true);
        expect(collection(call(undefined))).toBe(false);
        const field = AccessRules.Wrap(undefined, "field", () => []);
        expect(field(call(undefined))).toBe(true);
      });
      it("denies without calling the original", () => {
        const original = jest.fn(() => true);
        const wrapped = AccessRules.Wrap(original, "collection", () => [rule()]);
        expect(wrapped(call(editor))).toBe(false);
        expect(original).not.toHaveBeenCalled();
      });
      it("can be unwrapped to the original (or none)", () => {
        const original = () => true;
        expect(AccessRules.Unwrap(AccessRules.Wrap(original, "collection", () => []))).toBe(original);
        expect(AccessRules.Unwrap(AccessRules.Wrap(undefined, "field", () => []))).toBeUndefined();
        expect(AccessRules.Unwrap(original)).toBe(original);
        expect(AccessRules.IsWrapped(original)).toBe(false);
      });
    });

    describe("Validate", () => {
      const stories = {
        slug: "stories",
        versions: {},
        fields: [
          { name: "title", type: "text", required: true },
          { name: "summary", type: "text" },
          { name: "name", type: "text", required: true, localized: true },
        ],
      };
      it("accepts a valid deny and a valid filter", () => {
        expect(AccessRules.Validate(rule(), stories)).toEqual([]);
        expect(
          AccessRules.Validate(rule({ effect: "filter", where: { summary: { exists: true } } }), stories),
        ).toEqual([]);
        expect(AccessRules.Validate(rule({ operation: "readVersions" }), stories)).toEqual([]);
      });
      it("refuses protected collections, admin, and missing collections", () => {
        for (const slug of ["users", "roles", "api-clients", "access-rules"]) {
          expect(AccessRules.Validate(rule({ collectionSlug: slug }), { slug, fields: [] })).not.toEqual([]);
        }
        expect(AccessRules.Validate(rule({ roles: ["admin"] }), stories).join()).toMatch("admin role");
        expect(AccessRules.Validate(rule({ collectionSlug: "nope" }), undefined).join()).toMatch("Unknown collection");
      });
      it("checks the operation against the collection", () => {
        expect(AccessRules.Validate(rule({ operation: "unlock" }), stories).join()).toMatch("isn't an operation");
        expect(
          AccessRules.Validate(rule({ operation: "readVersions" }), { ...stories, versions: undefined }).join(),
        ).toMatch("isn't an operation");
      });
      it("limits filters to read, update, delete and readVersions, with a query", () => {
        expect(
          AccessRules.Validate(rule({ operation: "create", effect: "filter", where: { a: 1 } as any }), stories).join(),
        ).toMatch('accepts "deny" only');
        expect(AccessRules.Validate(rule({ effect: "filter" }), stories).join()).toMatch("needs a query");
      });
      it("checks field rules", () => {
        expect(AccessRules.Validate(rule({ field: "summary" }), stories)).toEqual([]);
        expect(AccessRules.Validate(rule({ field: "missing" }), stories).join()).toMatch('no field "missing"');
        expect(AccessRules.Validate(rule({ field: "summary", operation: "delete" }), stories).join()).toMatch(
          "create, read and update only",
        );
        expect(
          AccessRules.Validate(rule({ field: "summary", effect: "filter", where: { a: 1 } as any }), stories).join(),
        ).toMatch("can only deny");
      });
      it("refuses to hide fields that GraphQL always returns, unless GraphQL is off", () => {
        expect(AccessRules.Validate(rule({ field: "title" }), stories).join()).toMatch("GraphQL");
        expect(AccessRules.Validate(rule({ field: "title" }), stories, { graphQLEnabled: false })).toEqual([]);
        expect(AccessRules.Validate(rule({ field: "title", operation: "update" }), stories)).toEqual([]);
        expect(AccessRules.Validate(rule({ field: "name" }), stories)).toEqual([]);
      });
    });
  });

  describe("AccessRulesRegistry", () => {
    const build = () => {
      const storiesRead = jest.fn(({ req: { user } }) => (user ? true : { _status: { equals: "published" } }));
      const create = () => false;
      return {
        storiesRead,
        create,
        config: {
          collections: [
            {
              slug: "stories",
              versions: {},
              access: { read: storiesRead, create },
              fields: [
                { name: "title", type: "text" },
                { name: "price", type: "number", access: { read: create } },
              ],
            },
            { slug: "users", access: { read: create }, fields: [] },
          ],
        },
      };
    };

    afterEach(() => AccessRulesRegistry.Reset());

    it("changes nothing without rules", () => {
      const { config, storiesRead, create } = build();
      AccessRulesRegistry.SetRules([], config);
      const [stories] = config.collections as any[];
      expect(stories.access.read).toBe(storiesRead);
      expect(stories.access.create).toBe(create);
      expect(stories.access.readVersions).toBeUndefined();
      expect(stories.fields[0].access).toBeUndefined();
      expect(AccessRulesRegistry.InstalledCount()).toBe(0);
    });

    it("wraps only the targeted functions, and puts them back exactly", () => {
      const { config, storiesRead } = build();
      const [stories] = config.collections as any[];
      AccessRulesRegistry.SetRules(
        [
          rule({ key: "a", effect: "filter", where: { isPrivate: { equals: false } } as any, roles: ["public"] }),
          rule({ key: "b", operation: "readVersions" }),
          rule({ key: "c", field: "title", operation: "read", roles: ["public"] }),
        ],
        config,
      );
      expect(AccessRulesRegistry.InstalledCount()).toBe(3);
      expect(stories.access.read).not.toBe(storiesRead);
      expect(stories.access.read(call({ roles: ["public"] }))).toEqual({ isPrivate: { equals: false } });
      expect(stories.access.read(call(editor))).toBe(true);
      expect(stories.access.read(call(undefined))).toEqual({ _status: { equals: "published" } });
      expect(stories.access.readVersions(call(editor))).toBe(false);
      expect(stories.access.readVersions(call(admin))).toBe(true);
      expect(stories.fields[0].access.read(call({ roles: ["public"] }))).toBe(false);
      expect(stories.fields[0].access.read(call(editor))).toBe(true);

      AccessRulesRegistry.SetRules([], config);
      expect(stories.access.read).toBe(storiesRead);
      expect("readVersions" in stories.access).toBe(false);
      expect(stories.fields[0].access).toBeUndefined();
      expect(AccessRulesRegistry.InstalledCount()).toBe(0);
    });

    it("applies rule changes without re-wrapping", () => {
      const { config } = build();
      const [stories] = config.collections as any[];
      AccessRulesRegistry.SetRules([rule({ roles: ["editor"] })], config);
      const wrapper = stories.access.read;
      expect(wrapper(call(editor))).toBe(false);
      AccessRulesRegistry.SetRules([rule({ roles: ["public"] })], config);
      expect(stories.access.read).toBe(wrapper);
      expect(wrapper(call(editor))).toBe(true);
    });

    it("skips disabled and invalid rules, including protected collections", () => {
      const { config } = build();
      AccessRulesRegistry.SetRules(
        [
          rule({ enabled: false }),
          rule({ collectionSlug: "users" }),
          rule({ collectionSlug: "missing" }),
          rule({ effect: "filter" }),
        ],
        config,
      );
      expect(AccessRulesRegistry.Rules()).toEqual([]);
      expect(AccessRulesRegistry.InstalledCount()).toBe(0);
    });

    // An application authenticates as an API client with a custom role that a
    // custom entity names in accessByRoles.
    it("restricts API clients by their roles, as users", () => {
      const utils = new ConfigUtils([], { Env: {} });
      const orders: any = utils.TransformCollection({ collections: [] } as any, {
        slug: "orders",
        fields: [{ name: "title", type: "text" }],
        accessByRoles: { create: ["admin", "order-sync"], update: ["admin", "order-sync"], delete: ["admin"] },
      } as any);
      const config = { collections: [orders] };
      const before = orders.access.create;
      expect(before(call(client))).toBe(true);

      AccessRulesRegistry.SetRules([rule({ collectionSlug: "orders", operation: "create", roles: ["editor"] })], config);
      expect(orders.access.create(call(client))).toBe(true);

      AccessRulesRegistry.SetRules([rule({ collectionSlug: "orders", operation: "create" })], config);
      expect(orders.access.create(call(client))).toBe(false);
      expect(orders.access.create(call({ roles: ["admin"], collection: "api-clients" }))).toBe(true);

      AccessRulesRegistry.SetRules([], config);
      expect(orders.access.create).toBe(before);
    });

    it("maps stored documents and loads only enabled rules", async () => {
      expect(
        ToAccessRule({
          id: 7,
          key: "k",
          collectionSlug: "stories",
          operation: "read",
          effect: "deny",
          roles: [{ id: "public" }, "editor"],
          where: { a: 1 },
          field: "",
        }),
      ).toEqual({
        id: "7",
        key: "k",
        description: undefined,
        enabled: true,
        collectionSlug: "stories",
        operation: "read",
        field: undefined,
        roles: ["public", "editor"],
        anonymous: false,
        effect: "deny",
        where: undefined,
      });
      const payload = {
        collections: { "access-rules": {} },
        find: jest.fn(async () => ({ docs: [] })),
      };
      await AccessRulesRegistry.Load(payload);
      expect(payload.find).toHaveBeenCalledWith(
        expect.objectContaining({ where: { enabled: { equals: true } }, overrideAccess: true }),
      );
      expect(await AccessRulesRegistry.Load({ collections: {} })).toEqual([]);
    });

    it("reports not ready when the rules can't be loaded at startup", async () => {
      jest.useFakeTimers();
      const payload = {
        collections: { "access-rules": {} },
        config: { collections: [] },
        find: jest.fn(async () => {
          throw new Error("db down");
        }),
      };
      const started = AccessRulesRegistry.Start(payload, {});
      await jest.advanceTimersByTimeAsync(5000);
      await started;
      expect(AccessRulesRegistry.IsReady()).toBe(false);
      payload.find.mockImplementation(async () => ({ docs: [] }) as any);
      await AccessRulesRegistry.Refresh(payload);
      expect(AccessRulesRegistry.IsReady()).toBe(true);
      AccessRulesRegistry.Stop();
      jest.useRealTimers();
    });
  });
});

describe("the form of a filter", () => {
  it.each([
    [{ status: { equals: "open" } }],
    [{ price: { greater_than: 10, less_than: 100 } }],
    [{ "address.city": { in: ["Rome"] }, photo: { exists: false } }],
    [{ or: [{ a: { equals: 1 } }, { and: [{ b: { like: "x" } }] }] }],
  ])("%j can be used", (where) => {
    expect(FindFilterProblem(where)).toBeNull();
  });
  it.each([
    [{}, "at least one"],
    [[{ a: { equals: 1 } }], "is an object"],
    [{ status: "open" }, "needs an operator"],
    [{ status: null }, "needs an operator"],
    [{ status: {} }, "needs an operator"],
    [{ status: { equal: "open" } }, '"equal" (in "status")'],
    [{ status: { equals: "open", foo: 1 } }, '"foo"'],
    [{ address: { city: { equals: "Rome" } } }, "written with a dot"],
    [{ or: [] }, "a list of filters"],
    [{ and: { a: { equals: 1 } } }, "a list of filters"],
    [{ or: [{ a: { equals: 1 } }, { b: { is: 1 } }] }, '"is"'],
  ])("%j isn't a filter", (where, message) => {
    expect(FindFilterProblem(where)).toContain(message);
  });

  it("is checked on save; a rule that was saved before keeps its valid part", async () => {
    const where = { status: { equals: "open", foo: 1 } } as any;
    const filter = rule({ effect: "filter", where });
    const collection: any = {
      slug: "stories",
      access: { read: () => true },
      fields: [{ name: "status", type: "text" }],
    };
    const find = jest.fn();
    expect(
      await ValidateAccessRule(filter, {
        config: { collections: [collection] },
        find,
      }),
    ).toEqual([expect.stringContaining('"foo"')]);
    expect(find).not.toHaveBeenCalled();
    AccessRulesRegistry.SetRules([filter], { collections: [collection] });
    expect(collection.access.read(call(editor))).toEqual(where);
    AccessRulesRegistry.SetRules([], { collections: [collection] });
  });
});
