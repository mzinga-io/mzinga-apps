import { ConfigUtils } from "../../../src/utils";
import { CollectionCatalog } from "../../../src/utils/CollectionCatalog";
import { FieldPaths } from "../../../src/utils/FieldPaths";
import {
  ANONYMOUS,
  PermissionsMatrix,
  SYNTHETIC_USER_ID,
} from "../../../src/utils/PermissionsMatrix";
import { RolesRegistry } from "../../../src/utils/RolesRegistry";

/** Payload stub: collections in config order, `docs` per slug for find/count. */
const payloadWith = (
  configs: any[],
  docs: { [slug: string]: any[] } = {},
) => ({
  config: { collections: configs },
  collections: Object.fromEntries(
    [...configs.map((c) => c.slug), "roles", "users", "api-clients", "customEntities"].map(
      (slug) => [slug, {}],
    ),
  ),
  find: jest.fn(async ({ collection }) => ({ docs: docs[collection] || [] })),
  count: jest.fn(async ({ collection, where }) => ({
    totalDocs: (docs[collection] || []).filter((d) =>
      (d.roles || []).some((r: string) => where.roles.in.includes(r)),
    ).length,
  })),
});

const reqWith = (payload: any) => ({ payload, user: { id: "admin-1", roles: ["admin"] } }) as any;

describe("utils", () => {
  describe("FieldPaths", () => {
    const fields = [
      { name: "title", type: "text" },
      { name: "secret", type: "text", hidden: true },
      { name: "preview", type: "ui" },
      { type: "row", fields: [{ name: "price", type: "number" }] },
      {
        type: "tabs",
        tabs: [
          { label: "Unnamed", fields: [{ name: "summary", type: "text" }] },
          { name: "seo", fields: [{ name: "keywords", type: "text" }] },
        ],
      },
      {
        name: "meta",
        type: "group",
        fields: [{ name: "note", type: "text", label: { en: "Note", it: "Nota" } }],
      },
      { name: "items", type: "array", fields: [{ name: "sku", type: "text" }] },
      {
        name: "layout",
        type: "blocks",
        blocks: [{ slug: "quote", fields: [{ name: "text", type: "text" }] }],
      },
    ];

    it("lists data fields with dotted paths", () => {
      expect(FieldPaths.List(fields).map((f) => f.path)).toEqual([
        "title",
        "price",
        "summary",
        "seo.keywords",
        "meta",
        "meta.note",
        "items",
        "items.sku",
        "layout",
        "layout.quote.text",
      ]);
    });

    it("finds a field by path and reads localized labels", () => {
      expect(FieldPaths.Find(fields, "meta.note")?.label).toBe("Note");
      expect(FieldPaths.Find(fields, "secret")).toBeUndefined();
    });
  });

  describe("PermissionsMatrix", () => {
    afterEach(() => RolesRegistry.SetCustomRoles([]));

    it("adds readVersions with versions and unlock with auth", () => {
      expect(PermissionsMatrix.OperationsFor({})).toEqual([
        "create",
        "read",
        "update",
        "delete",
      ]);
      expect(
        PermissionsMatrix.OperationsFor({ versions: {}, auth: {} }),
      ).toEqual(["create", "read", "update", "delete", "readVersions", "unlock"]);
    });

    it("builds a caller with only the role, keeping the rest of the request", () => {
      const req = { payload: { x: 1 }, user: { id: "real", roles: ["admin"] }, context: { a: 1 } } as any;
      const caller: any = PermissionsMatrix.CallerRequest(req, "editor");
      expect(caller.user).toMatchObject({ id: SYNTHETIC_USER_ID, roles: ["editor"] });
      expect(caller.payload).toBe(req.payload);
      expect(caller.context).toEqual({});
      expect(req.user.id).toBe("real");
      expect((PermissionsMatrix.CallerRequest(req) as any).user).toBeUndefined();
    });

    describe("Evaluate", () => {
      const req = { user: { roles: ["editor"] } } as any;
      it("describes true, false and queries", async () => {
        expect(await PermissionsMatrix.Evaluate(() => true, { req }, "collection")).toEqual({ result: "allowed" });
        expect(await PermissionsMatrix.Evaluate(() => undefined, { req }, "collection")).toEqual({ result: "denied" });
        expect(
          await PermissionsMatrix.Evaluate(async () => ({ by: { equals: "x" } }), { req }, "collection"),
        ).toEqual({ result: "filtered", where: { by: { equals: "x" } } });
      });
      it("uses core's default when a collection has no function", async () => {
        expect(await PermissionsMatrix.Evaluate(undefined, { req }, "collection")).toEqual({ result: "allowed" });
        expect(await PermissionsMatrix.Evaluate(undefined, { req: {} as any }, "collection")).toEqual({
          result: "denied",
        });
      });
      it("shows fields without a function as inheriting, and never as filtered", async () => {
        expect(await PermissionsMatrix.Evaluate(undefined, { req }, "field")).toEqual({ result: "inherit" });
        expect(await PermissionsMatrix.Evaluate(() => ({ a: 1 }), { req }, "field")).toEqual({ result: "allowed" });
      });
      it("reports errors instead of failing", async () => {
        expect(
          await PermissionsMatrix.Evaluate(() => {
            throw new Error("boom");
          }, { req }, "collection"),
        ).toEqual({ result: "error", error: "boom" });
      });
    });

    describe("Compute", () => {
      const utils = new ConfigUtils([], { Env: {} });

      // The tenant case: an application authenticates with a key that has a
      // custom role, and a custom entity names that role in accessByRoles.
      const orders: any = utils.TransformCollection({ collections: [] } as any, {
        slug: "orders",
        fields: [
          { name: "title", type: "text" },
          { name: "internal", type: "text", safeAccess: { read: "({ req }) => Boolean(req.user?.roles?.includes('admin'))" } },
        ],
        accessByRoles: {
          create: ["admin", "order-sync"],
          update: ["admin", "order-sync"],
          delete: ["admin"],
        },
        safeAccess: { read: "({ req }) => Boolean(req.user)" },
      } as any);

      const stories = {
        slug: "stories",
        labels: { plural: { en: "Stories", it: "Storie" } },
        admin: { group: "Content" },
        versions: { drafts: true },
        access: {
          read: ({ req: { user } }) => (user ? true : { _status: { equals: "published" } }),
          create: ({ req: { user } }) => Boolean(user?.roles?.includes("editor")),
        },
        fields: [{ name: "title", type: "text" }],
      };

      beforeAll(() => {
        CollectionCatalog.SetBuiltIn(["stories"]);
        CollectionCatalog.SetCustomEntities(["orders"]);
      });

      it("computes every role and anonymous, for collections and fields", async () => {
        RolesRegistry.SetCustomRoles([{ id: "order-sync" }]);
        const payload = payloadWith([stories, orders], {
          roles: [{ id: "order-sync", label: "Order sync" }],
          "api-clients": [{ id: "c1", roles: ["order-sync"] }],
          users: [{ id: "u1", roles: ["editor"] }],
        });
        const matrix = await PermissionsMatrix.Compute(reqWith(payload));

        expect(matrix.anonymousKey).toBe(ANONYMOUS);
        const roleIds = matrix.roles.map((r) => r.id);
        expect(roleIds.slice(0, 6)).toEqual(["admin", "editor", "mzinga-owner", "pipelines-admin", "public", "integration"]);
        expect(matrix.roles.find((r) => r.id === "order-sync")).toMatchObject({
          label: "Order sync",
          builtIn: false,
          known: true,
          apiClients: 1,
          users: 0,
        });
        expect(matrix.roles.find((r) => r.id === "editor")?.users).toBe(1);

        const story = matrix.collections.find((c) => c.slug === "stories");
        expect(story).toMatchObject({ label: "Stories", group: "Content", kind: "built-in" });
        expect(Object.keys(story.operations)).toEqual(["create", "read", "update", "delete", "readVersions"]);
        expect(story.operations.read[ANONYMOUS]).toEqual({
          result: "filtered",
          where: { _status: { equals: "published" } },
        });
        expect(story.operations.create.editor.result).toBe("allowed");
        expect(story.operations.create.public.result).toBe("denied");
        // No function: core's default, any logged-in user.
        expect(story.operations.update.public.result).toBe("allowed");
        expect(story.operations.update[ANONYMOUS].result).toBe("denied");

        const order = matrix.collections.find((c) => c.slug === "orders");
        expect(order.kind).toBe("custom-entity");
        expect(order.operations.create["order-sync"].result).toBe("allowed");
        expect(order.operations.update["order-sync"].result).toBe("allowed");
        expect(order.operations.delete["order-sync"].result).toBe("denied");
        expect(order.operations.read["order-sync"].result).toBe("allowed");
        expect(order.operations.create.editor.result).toBe("denied");
        const internal = order.fields.find((f) => f.path === "internal");
        expect(internal.operations.read["order-sync"].result).toBe("denied");
        expect(internal.operations.read.admin.result).toBe("allowed");
        const title = order.fields.find((f) => f.path === "title");
        expect(title.operations.read["order-sync"].result).toBe("inherit");
      });

      it("lists roles that custom entities use but nobody created", async () => {
        const payload = payloadWith([orders], {
          customEntities: [{ jsonDefinition: { json: { accessByRoles: { read: ["ghost"] } } } }],
        });
        const matrix = await PermissionsMatrix.Compute(reqWith(payload));
        expect(matrix.roles.find((r) => r.id === "ghost")).toMatchObject({ known: false });
      });

      it("filters by role and collection", async () => {
        const payload = payloadWith([stories, orders]);
        const matrix = await PermissionsMatrix.Compute(reqWith(payload), {
          role: "editor",
          collection: "orders",
        });
        expect(matrix.roles.map((r) => r.id)).toEqual(["editor"]);
        expect(matrix.collections.map((c) => c.slug)).toEqual(["orders"]);
        expect(Object.keys(matrix.collections[0].operations.create)).toEqual([ANONYMOUS, "editor"]);
      });

      it("evaluates a role that doesn't exist yet when asked for it", async () => {
        const payload = payloadWith([orders]);
        const matrix = await PermissionsMatrix.Compute(reqWith(payload), { role: "order-sync" });
        expect(matrix.roles).toEqual([
          expect.objectContaining({ id: "order-sync", known: false }),
        ]);
        expect(matrix.collections[0].operations.create["order-sync"].result).toBe("allowed");
      });
    });
  });
});
