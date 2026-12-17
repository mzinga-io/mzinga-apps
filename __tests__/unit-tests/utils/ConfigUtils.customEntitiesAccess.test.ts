import { transformToSafeAccess } from "../../../src/customizations/CustomEntities";
import { ConfigUtils } from "../../../src/utils";
import { RolesRegistry } from "../../../src/utils/RolesRegistry";

const withRoles = (roles?: string[], id = "user-1") =>
  ({ req: { user: roles ? { id, roles } : undefined } }) as any;

const definition = (extra: any = {}) =>
  ({
    slug: "articles",
    fields: [{ name: "title", type: "text" }],
    ...extra,
  }) as any;

describe("utils", () => {
  describe("ConfigUtils custom entity access", () => {
    const config = { collections: [] } as any;

    describe("CUSTOM_ENTITIES_DEFAULT_ACCESS=open (1.x behaviour)", () => {
      const utils = new ConfigUtils([], {
        Env: { CUSTOM_ENTITIES_DEFAULT_ACCESS: "open" },
      });
      it("leaves an entity without rules to core's default", () => {
        const result: any = utils.TransformCollection(config, definition());
        expect(result.access).toEqual({});
      });
      it("keeps operations missing from accessByRoles denied to everyone", () => {
        const result: any = utils.TransformCollection(
          config,
          definition({ accessByRoles: { update: ["editor"] } }),
        );
        expect(result.access.update(withRoles(["editor"]))).toBe(true);
        expect(result.access.read(withRoles(["admin"]))).toBeFalsy();
      });
    });

    describe.each([
      ["closed by default (no CUSTOM_ENTITIES_DEFAULT_ACCESS)", {}],
      [
        "CUSTOM_ENTITIES_DEFAULT_ACCESS=closed",
        { CUSTOM_ENTITIES_DEFAULT_ACCESS: "closed" },
      ],
    ])("%s", (_label, Env) => {
      const utils = new ConfigUtils([], { Env });
      it("gives every unset operation to staff only", () => {
        const result: any = utils.TransformCollection(config, definition());
        for (const op of [
          "create",
          "read",
          "update",
          "delete",
          "readVersions",
          "unlock",
        ]) {
          expect(result.access[op](withRoles(["editor"]))).toBe(true);
          expect(result.access[op](withRoles(["public"]))).toBe(false);
          expect(result.access[op](withRoles())).toBe(false);
        }
      });
      it("keeps the operations the definition sets", () => {
        const result: any = utils.TransformCollection(
          config,
          definition({
            safeAccess: { read: "() => true" },
            accessByRoles: { delete: ["admin"] },
          }),
        );
        expect(result.access.read(withRoles())).toBe(true);
        expect(result.access.delete(withRoles(["editor"]))).toBe(false);
        expect(result.access.delete(withRoles(["admin"]))).toBe(true);
        expect(result.access.update(withRoles(["editor"]))).toBe(true);
        expect(result.access.update(withRoles(["public"]))).toBe(false);
      });
    });

    describe("accessByRoles role names", () => {
      const utils = new ConfigUtils([], { Env: {} });
      it("escapes quotes in role names", () => {
        const result: any = utils.TransformCollection(
          config,
          definition({ accessByRoles: { read: ["o'brien"] } }),
        );
        expect(result.access.read(withRoles(["o'brien"]))).toBe(true);
        expect(result.access.read(withRoles(["editor"]))).toBe(false);
      });
      it("reports roles that aren't configured", () => {
        expect(
          utils.GetUnknownRoles(
            definition({
              accessByRoles: { read: ["admin", "finanse"] },
              extends: { accessByRoles: { update: ["editor", "ghost"] } },
            }),
          ),
        ).toEqual(["finanse", "ghost"]);
      });
      it("ignores PAYLOAD_PUBLIC_ADDITIONAL_ROLES (no longer read)", () => {
        const withExtra = new ConfigUtils([], {
          Env: { PAYLOAD_PUBLIC_ADDITIONAL_ROLES: "finance" },
        });
        expect(
          withExtra.GetUnknownRoles(
            definition({ accessByRoles: { read: ["finance", "editor"] } }),
          ),
        ).toEqual(["finance"]);
      });
      it("accepts custom roles from the roles collection", () => {
        RolesRegistry.SetCustomRoles([{ id: "finance" }]);
        try {
          expect(
            new ConfigUtils([], { Env: {} }).GetUnknownRoles(
              definition({ accessByRoles: { read: ["finance", "editor"] } }),
            ),
          ).toEqual([]);
        } finally {
          RolesRegistry.SetCustomRoles([]);
        }
      });
    });

    describe("extension fields", () => {
      it("converts safeAccess on fields added through extends", () => {
        const utils = new ConfigUtils([], { Env: {} });
        const base = { slug: "stories", fields: [], access: {} };
        const result: any = utils.TransformCollection(
          { collections: [base] } as any,
          {
            slug: "stories-ext",
            fields: [],
            extends: {
              collection: "stories",
              fields: [
                {
                  name: "internalNotes",
                  type: "textarea",
                  safeAccess: {
                    read: "({ req }) => req.user?.roles?.includes('editor')",
                  },
                },
              ],
            },
          } as any,
        );
        const field = result.fields.find((f) => f.name === "internalNotes");
        expect(field.safeAccess).toBeUndefined();
        expect(field.access.read(withRoles(["editor"]))).toBe(true);
        expect(field.access.read(withRoles(["public"]))).toBe(false);
      });
    });
  });

  describe("CustomEntities loader", () => {
    it("keeps readVersions and unlock from safeAccess", () => {
      const result = transformToSafeAccess({
        read: "() => true",
        readVersions: "() => false",
        unlock: "() => false",
      } as any);
      expect(result.read).toBe("() => true");
      expect(result.readVersions).toBe("() => false");
      expect(result.unlock).toBe("() => false");
    });
  });
});
