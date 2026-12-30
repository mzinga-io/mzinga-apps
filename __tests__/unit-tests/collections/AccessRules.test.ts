jest.mock("../../../src/components/fields/AccessRulePreviewField", () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock("../../../src/components/fields/CustomEntitiesJsonEditor", () => ({
  CustomEntitiesJsonEditorCell: () => null,
  CustomEntitiesJsonEditorField: () => null,
}));

import mongoose from "mongoose";
import AccessRules, {
  GenerateKey,
  NormalizeRule,
  RULE_KEY_PATTERN,
  ValidateAccessRule,
} from "../../../src/collections/AccessRules";
import CustomEntities from "../../../src/collections/CustomEntities";
import { ConfigUtils } from "../../../src/utils";
import { AccessRulesRegistry } from "../../../src/utils/AccessRulesRegistry";
import { CollectionCatalog } from "../../../src/utils/CollectionCatalog";
import {
  ANONYMOUS,
  PermissionsMatrix,
} from "../../../src/utils/PermissionsMatrix";

const admin = { id: "a1", roles: ["admin"] };
const editor = { id: "e1", roles: ["editor"] };

const stories = {
  slug: "stories",
  versions: {},
  access: {
    read: ({ req: { user } }) =>
      user ? true : { _status: { equals: "published" } },
    create: ({ req: { user } }) =>
      Boolean(user?.roles?.some((r) => ["admin", "editor"].includes(r))),
  },
  fields: [
    { name: "title", type: "text", required: true },
    { name: "summary", type: "text" },
  ],
};

/** Payload stub with an in-memory access-rules collection. */
const payloadWith = (rules: any[] = []) => {
  const store = rules.map((r, i) => ({ id: String(i + 1), ...r }));
  return {
    store,
    config: { collections: [stories], graphQL: {} },
    collections: { stories: {}, roles: {}, "access-rules": {} },
    find: jest.fn(async ({ collection, where }) => {
      if (collection === "roles") {
        const ids = ["admin", "editor", "public", "order-sync"].filter(
          (id) => !where?.id?.in || where.id.in.includes(id),
        );
        return { docs: ids.map((id) => ({ id })) };
      }
      if (collection === "access-rules") {
        return { docs: store };
      }
      if (where?.bad) {
        throw new Error("The following path cannot be queried: bad");
      }
      return { docs: [] };
    }),
    findVersions: jest.fn(async () => ({ docs: [] })),
    count: jest.fn(async () => ({ totalDocs: 0 })),
    create: jest.fn(async ({ data }) => {
      store.push({ id: String(store.length + 1), ...data });
    }),
    update: jest.fn(async ({ id, data }) => {
      const doc = store.find((d) => d.id === id);
      Object.assign(doc, data);
    }),
    delete: jest.fn(async ({ id }) => {
      store.splice(
        store.findIndex((d) => d.id === id),
        1,
      );
    }),
  };
};

const response = () => {
  const res: any = {};
  res.set = jest.fn(() => res);
  res.status = jest.fn(() => res);
  res.json = jest.fn(() => res);
  return res;
};

const endpoint = (path: string) =>
  AccessRules.endpoints &&
  (AccessRules.endpoints as any[]).find((e) => e.path === path).handler;

const denyPublicSummary = {
  key: "hide-summary",
  description: "Hide summaries from public users",
  collectionSlug: "stories",
  operation: "read",
  field: "summary",
  roles: ["public"],
  effect: "deny",
};

describe("collections", () => {
  describe("AccessRules", () => {
    afterEach(() => AccessRulesRegistry.Reset());

    it("is admin-only, history included", () => {
      for (const op of ["read", "create", "update", "delete", "readVersions"]) {
        expect(AccessRules.access[op]({ req: { user: admin } })).toBe(true);
        expect(AccessRules.access[op]({ req: { user: editor } })).toBeFalsy();
      }
      expect(AccessRules.versions).toBeTruthy();
    });

    it("uses no field name that Mongoose reserves on documents", () => {
      const reserved = (mongoose.Schema as any).reserved;
      for (const field of AccessRules.fields as any[]) {
        if (field.name) {
          expect([field.name, Boolean(reserved[field.name])]).toEqual([
            field.name,
            false,
          ]);
        }
      }
    });

    it("never offers protected collections as targets", () => {
      const field: any = AccessRules.fields.find(
        (f: any) => f.name === "collectionSlug",
      );
      const payload = {
        collections: {
          stories: {},
          forms: {},
          users: {},
          roles: {},
          "api-clients": {},
          "access-rules": {},
        },
      };
      expect(field.type).toBe("text");
      expect(field.validate("stories", { payload })).toBe(true);
      expect(field.validate("forms", { payload })).toBe(true);
      for (const slug of ["users", "roles", "api-clients", "access-rules"]) {
        expect(field.custom.exclude).toContain(slug);
        expect(field.validate(slug, { payload })).not.toBe(true);
      }
    });

    it("generates keys and normalizes rules", () => {
      expect(GenerateKey("Hide drafts from Public!")).toMatch(
        /^hide-drafts-from-public-[a-z0-9]{1,4}$/,
      );
      expect(RULE_KEY_PATTERN.test(GenerateKey(""))).toBe(true);
      expect(
        NormalizeRule({
          id: "9",
          key: "k",
          effect: "deny",
          where: { a: 1 },
          roles: [{ id: "public" }],
          extra: 1,
        }),
      ).toEqual({
        key: "k",
        description: undefined,
        enabled: true,
        collectionSlug: undefined,
        operation: undefined,
        field: null,
        roles: ["public"],
        anonymous: false,
        effect: "deny",
        where: null,
      });
    });

    describe("ValidateAccessRule", () => {
      it("accepts a valid rule", async () => {
        expect(
          await ValidateAccessRule(denyPublicSummary as any, payloadWith()),
        ).toEqual([]);
      });
      it("refuses unknown roles and bad keys", async () => {
        const errors = await ValidateAccessRule(
          { ...denyPublicSummary, key: "Bad Key", roles: ["ghost"] } as any,
          payloadWith(),
        );
        expect(errors.join()).toMatch("Unknown role(s): ghost");
        expect(errors.join()).toMatch("lowercase letters");
      });
      it("runs filters once against the collection or its versions", async () => {
        const payload = payloadWith();
        const filter = { ...denyPublicSummary, field: null, effect: "filter" };
        expect(
          await ValidateAccessRule(
            { ...filter, where: { summary: { exists: true } } } as any,
            payload,
          ),
        ).toEqual([]);
        expect(
          (
            await ValidateAccessRule(
              { ...filter, where: { bad: { equals: 1 } } } as any,
              payload,
            )
          ).join(),
        ).toMatch("can't be used");
        await ValidateAccessRule(
          {
            ...filter,
            operation: "readVersions",
            where: { "version.summary": { exists: true } },
          } as any,
          payload,
        );
        expect(payload.findVersions).toHaveBeenCalled();
      });
    });

    describe("hooks", () => {
      it("generates a key on create only", () => {
        const [beforeValidate] = AccessRules.hooks.beforeValidate as any[];
        expect(beforeValidate({ data: { description: "x y" } }).key).toMatch(
          /^x-y-/,
        );
        expect(
          beforeValidate({ data: {}, originalDoc: { key: "kept" } }).key,
        ).toBeUndefined();
      });
      it("refuses invalid rules on save, merging partial updates", async () => {
        const [beforeChange] = AccessRules.hooks.beforeChange as any[];
        const req = { payload: payloadWith() };
        await expect(
          beforeChange({
            data: { ...denyPublicSummary, collectionSlug: "users" },
            req,
          }),
        ).rejects.toThrow("can't target");
        await expect(
          beforeChange({
            data: { roles: ["admin"] },
            originalDoc: denyPublicSummary,
            req,
          }),
        ).rejects.toThrow("admin role");
        const saved = await beforeChange({
          data: { enabled: false },
          originalDoc: denyPublicSummary,
          req,
        });
        expect(saved).toMatchObject({
          enabled: false,
          field: "summary",
          roles: ["public"],
          where: null,
        });
      });
    });

    describe("endpoints", () => {
      it("are admin-only", async () => {
        for (const path of ["/export", "/import", "/preview"]) {
          const res = response();
          await endpoint(path)(
            { user: editor, payload: payloadWith(), body: {} },
            res,
          );
          expect(res.status).toHaveBeenCalledWith(403);
        }
      });

      it("previews the cells a draft rule changes, without saving", async () => {
        CollectionCatalog.SetBuiltIn(["stories"]);
        const payload = payloadWith();
        const res = response();
        await endpoint("/preview")(
          {
            user: admin,
            payload,
            body: {
              ...denyPublicSummary,
              field: null,
              operation: "create",
              roles: [],
            },
          },
          res,
        );
        expect(res.status).toHaveBeenCalledWith(200);
        const { changes } = res.json.mock.calls[0][0];
        // Editors could create; the rule denies them. Admins and anonymous unchanged.
        expect(changes).toContainEqual(
          expect.objectContaining({
            operation: "create",
            caller: "editor",
            before: { result: "allowed" },
            after: expect.objectContaining({ result: "denied" }),
          }),
        );
        expect(changes.find((c) => c.caller === "admin")).toBeUndefined();
        expect(payload.create).not.toHaveBeenCalled();
      });

      it("doesn't take the time in a filter for a change", async () => {
        CollectionCatalog.SetBuiltIn(["stories"]);
        const payload: any = payloadWith();
        const stories = payload.config.collections.find(
          (c: any) => c.slug === "stories",
        );
        payload.config = {
          ...payload.config,
          collections: [
            {
              ...stories,
              access: {
                ...stories.access,
                read: () => ({
                  publishDate: {
                    less_than: new Date(Date.now()).toISOString(),
                  },
                }),
              },
            },
          ],
        };
        const now = jest.spyOn(Date, "now");
        let clock = 1_800_000_000_000;
        now.mockImplementation(() => (clock += 1));
        const res = response();
        await endpoint("/preview")(
          {
            user: admin,
            payload,
            body: {
              ...denyPublicSummary,
              field: null,
              operation: "create",
              roles: [],
            },
          },
          res,
        );
        now.mockRestore();
        const { changes } = res.json.mock.calls[0][0];
        expect(changes.length).toBeGreaterThan(0);
        expect(changes.filter((c) => c.operation === "read")).toEqual([]);
      });

      it("refuses an invalid preview", async () => {
        const res = response();
        await endpoint("/preview")(
          {
            user: admin,
            payload: payloadWith(),
            body: { collectionSlug: "users" },
          },
          res,
        );
        expect(res.status).toHaveBeenCalledWith(400);
      });

      it("exports rules without IDs", async () => {
        const res = response();
        await endpoint("/export")(
          { user: admin, payload: payloadWith([denyPublicSummary]) },
          res,
        );
        const body = res.json.mock.calls[0][0];
        expect(body).toMatchObject({
          format: "mzinga-access-rules",
          version: 1,
        });
        expect(body.rules).toEqual([NormalizeRule(denyPublicSummary)]);
        expect(body.rules[0].id).toBeUndefined();
      });

      it("imports nothing when a rule is invalid", async () => {
        const payload = payloadWith();
        const res = response();
        await endpoint("/import")(
          {
            user: admin,
            payload,
            body: {
              rules: [
                denyPublicSummary,
                { ...denyPublicSummary, key: "other", collectionSlug: "roles" },
              ],
            },
          },
          res,
        );
        expect(res.status).toHaveBeenCalledWith(400);
        expect(res.json.mock.calls[0][0].rules).toEqual([
          expect.objectContaining({ index: 1, key: "other" }),
        ]);
        expect(payload.create).not.toHaveBeenCalled();
      });

      it("merges by key, and replace deletes what's missing; dry run writes nothing", async () => {
        const existing = [
          { ...NormalizeRule(denyPublicSummary) },
          {
            ...NormalizeRule({
              ...denyPublicSummary,
              key: "old",
              description: "Old",
            }),
          },
        ];
        const payload = payloadWith(existing);
        const changed = { ...denyPublicSummary, description: "Changed" };
        const added = {
          ...denyPublicSummary,
          key: "new-one",
          description: "New",
          operation: "update",
        };

        const dry = response();
        await endpoint("/import")(
          {
            user: admin,
            payload,
            body: { rules: [changed, added], mode: "replace", dryRun: true },
          },
          dry,
        );
        expect(dry.json.mock.calls[0][0]).toMatchObject({
          created: ["new-one"],
          updated: ["hide-summary"],
          deleted: ["old"],
          dryRun: true,
        });
        expect(payload.create).not.toHaveBeenCalled();

        const res = response();
        await endpoint("/import")(
          {
            user: admin,
            payload,
            body: { rules: [changed, added], mode: "replace" },
          },
          res,
        );
        expect(res.status).toHaveBeenCalledWith(200);
        expect(payload.store.map((d) => d.key).sort()).toEqual([
          "hide-summary",
          "new-one",
        ]);
        expect(
          payload.store.find((d) => d.key === "hide-summary").description,
        ).toBe("Changed");

        const again = response();
        await endpoint("/import")(
          { user: admin, payload, body: { rules: [changed, added] } },
          again,
        );
        expect(again.json.mock.calls[0][0]).toMatchObject({
          unchanged: ["hide-summary", "new-one"],
          created: [],
          updated: [],
        });
      });
    });
  });

  describe("PermissionsMatrix with access rules", () => {
    afterEach(() => AccessRulesRegistry.Reset());

    it("shows rule restrictions once, even while the wrappers are installed", async () => {
      const rules: any[] = [
        {
          key: "f",
          collectionSlug: "stories",
          operation: "read",
          roles: ["public"],
          effect: "filter",
          where: { summary: { exists: true } },
        },
        {
          key: "d",
          collectionSlug: "stories",
          operation: "read",
          field: "summary",
          effect: "deny",
        },
      ];
      const config = { collections: [stories] };
      AccessRulesRegistry.SetRules(rules, config);
      const payload = { ...payloadWith(), config };
      const matrix = await PermissionsMatrix.Compute(
        { payload, user: admin } as any,
        {
          rules: AccessRulesRegistry.Rules(),
        },
      );
      const [s] = matrix.collections;
      expect(matrix.rules).toBe(2);
      expect(s.operations.read.public).toEqual({
        result: "filtered",
        where: { summary: { exists: true } },
        restrictedBy: [{ key: "f", effect: "filter" }],
      });
      expect(s.operations.read.editor).toEqual({ result: "allowed" });
      expect(s.operations.read.admin).toEqual({ result: "allowed" });
      const summary = s.fields.find((f) => f.path === "summary");
      expect(summary.operations.read[ANONYMOUS]).toMatchObject({
        result: "denied",
      });
      expect(summary.operations.read.admin).toEqual({ result: "inherit" });
    });
  });

  describe("custom entity slugs", () => {
    it("refuses a custom entity named like a built-in collection", async () => {
      CollectionCatalog.SetBuiltIn(["stories", "access-rules"]);
      CollectionCatalog.SetCustomEntities([]);
      const [beforeValidate] = CustomEntities.hooks.beforeValidate as any[];
      await expect(
        beforeValidate({
          data: {
            name: "Access rules",
            slug: "access-rules",
            jsonDefinition: { json: {} },
          },
          req: { payload: { collections: {}, config: { collections: [] } } },
        }),
      ).rejects.toThrow(
        '"access-rules" is used by a built-in or plugin collection',
      );
    });

    it.each([
      ["no definition", {}],
      [
        "a definition without json",
        { jsonDefinition: { slug: "bad", fields: [] } },
      ],
      ["json that isn't an object", { jsonDefinition: { json: "fields" } }],
      ["json as an array", { jsonDefinition: { json: [] } }],
    ])("answers 400, not 500, for %s", async (_label, extra) => {
      const [beforeValidate] = CustomEntities.hooks.beforeValidate as any[];
      const result = beforeValidate({
        data: { name: "Bad", ...extra },
        req: { payload: { collections: {}, config: { collections: [] } } },
      });
      await expect(result).rejects.toMatchObject({ status: 400 });
      await expect(result).rejects.toThrow('"jsonDefinition": { "json"');
    });

    it("skips a custom entity whose slug is taken instead of stopping startup", () => {
      const utils = new ConfigUtils([], { Env: {} });
      const config: any = {
        collections: [{ slug: "access-rules", fields: [] }],
      };
      utils.FilterValidCollections(config, [
        { slug: "access-rules", fields: [{ name: "x", type: "text" }] } as any,
      ]);
      expect(config.collections).toHaveLength(1);
    });
  });
});
