import type { Config } from "mzinga/config";
import Users from "../../../src/collections/Users";
import {
  CustomEntityTemplates,
  GetCustomEntityTemplate,
} from "../../../src/statics/custom-entities";
import { ConfigUtils } from "../../../src/utils";

const withRoles = (roles?: string[], id = "user-1") =>
  ({ req: { user: roles ? { id, roles } : undefined } }) as any;

const anonymous = withRoles();
const publicUser = withRoles(["public"]);
const editor = withRoles(["editor"]);
const admin = withRoles(["admin"]);
const PUBLISHED = { _status: { equals: "published" } };

/** Loads a template the way a saved definition is loaded. */
const load = (value: string, env: Record<string, string> = {}) => {
  const template = GetCustomEntityTemplate(value);
  const definition = JSON.parse(JSON.stringify(template.definition));
  definition.slug = `tpl-${value.toLowerCase()}`;
  const utils = new ConfigUtils([], { Env: env });
  const config = { collections: [Users] } as unknown as Config;
  utils.FilterValidCollections(config, [definition]);
  return config.collections.find((c) => c.slug === definition.slug) as any;
};

const field = (collection: any, name: string) =>
  collection.fields.find((f) => f.name === name);

describe("statics", () => {
  describe("custom entity templates", () => {
    it("have unique values and keep the stored legacy values", () => {
      const values = CustomEntityTemplates.map((t) => t.value);
      expect(new Set(values).size).toBe(values.length);
      expect(values).toEqual(
        expect.arrayContaining([
          "SimpleEntity",
          "AdvancedEntity",
          "ExtensionEntity",
        ]),
      );
    });

    describe.each(["open", "closed"])(
      "with CUSTOM_ENTITIES_DEFAULT_ACCESS=%s",
      (mode) => {
        const env = { CUSTOM_ENTITIES_DEFAULT_ACCESS: mode };
        it.each(
          CustomEntityTemplates.filter((t) => !t.isExtension).map(
            (t) => t.value,
          ),
        )("%s passes schema validation and uses only known roles", (value) => {
          const collection = load(value, env);
          expect(collection).toBeDefined();
          const utils = new ConfigUtils([], { Env: env });
          expect(
            utils.GetUnknownRoles(GetCustomEntityTemplate(value).definition),
          ).toEqual([]);
          // Writes are never open to non-staff users, except in the owner
          // template, where users manage their own records (tested below).
          if (value !== "OwnedEntity") {
            expect(collection.access.create(publicUser)).toBeFalsy();
            expect(collection.access.update(publicUser)).toBeFalsy();
            expect(collection.access.delete(publicUser)).toBeFalsy();
            expect(collection.access.create(editor)).toBe(true);
          }
          expect(collection.access.create(anonymous)).toBeFalsy();
        });
      },
    );

    it("Simple: logged-in users read, staff write, admins delete", () => {
      const c = load("SimpleEntity");
      expect(c.access.read(anonymous)).toBe(false);
      expect(c.access.read(publicUser)).toBe(true);
      expect(c.access.update(editor)).toBe(true);
      expect(c.access.delete(editor)).toBe(false);
      expect(c.access.delete(admin)).toBe(true);
    });

    it("Simple Public: anonymous users read", () => {
      const c = load("SimplePublicEntity");
      expect(c.access.read(anonymous)).toBe(true);
      expect(c.access.create(publicUser)).toBe(false);
    });

    it("Versioning: history for staff only, no drafts", () => {
      const c = load("VersionedEntity");
      expect(c.versions.drafts).toBeFalsy();
      expect(c.access.readVersions(editor)).toBe(true);
      expect(c.access.readVersions(publicUser)).toBe(false);
    });

    it("Published status: non-staff see published only", () => {
      const c = load("PublishedEntity");
      expect(c.versions.drafts).toBeTruthy();
      expect(c.access.read(editor)).toBe(true);
      expect(c.access.read(publicUser)).toEqual(PUBLISHED);
      expect(c.access.read(anonymous)).toEqual(PUBLISHED);
    });

    it("Published status and private flag: anonymous users also skip private records", () => {
      const c = load("AdvancedEntity");
      expect(field(c, "isPrivate")).toBeDefined();
      expect(c.access.read(editor)).toBe(true);
      expect(c.access.read(publicUser)).toEqual(PUBLISHED);
      const forAnonymous = c.access.read(anonymous);
      expect(forAnonymous.and[0]).toEqual(PUBLISHED);
      expect(JSON.stringify(forAnonymous.and[1])).toContain("isPrivate");
    });

    it("Staff-only fields: hidden from non-staff, records public", () => {
      const c = load("StaffFieldsEntity");
      expect(c.access.read(anonymous)).toBe(true);
      for (const name of ["costPrice", "internalNotes"]) {
        const f = field(c, name);
        expect(f.access.read(editor)).toBe(true);
        expect(f.access.read(publicUser)).toBe(false);
        expect(f.access.read(anonymous)).toBe(false);
        expect(f.access.update(publicUser)).toBe(false);
      }
      expect(field(c, "price").access).toBeUndefined();
    });

    it("Members-only fields: meeting link for logged-in users only", () => {
      const c = load("MembersFieldsEntity");
      const f = field(c, "meetingLink");
      expect(f.access.read(publicUser)).toBe(true);
      expect(f.access.read(anonymous)).toBe(false);
    });

    it("Owner field: creator becomes owner, users see their own records", () => {
      const c = load("OwnedEntity");
      expect(c.access.create(publicUser)).toBe(true);
      expect(c.access.create(anonymous)).toBe(false);
      expect(c.access.read(editor)).toBe(true);
      expect(c.access.read(withRoles(["public"], "u-42"))).toEqual({
        owner: { equals: "u-42" },
      });
      expect(c.access.read(anonymous)).toBe(false);
      const owner = field(c, "owner");
      expect(owner.access.update(publicUser)).toBe(false);
      expect(owner.access.update(admin)).toBe(true);
      const setOwner = owner.hooks.beforeChange[0];
      expect(
        setOwner({
          req: { user: { id: "u-42", roles: ["public"] } },
          operation: "create",
          value: "someone-else",
        }),
      ).toBe("u-42");
      expect(
        setOwner({
          req: { user: { id: "a-1", roles: ["admin"] } },
          operation: "create",
          value: "u-42",
        }),
      ).toBe("u-42");
    });

    it("Extension: uses only known roles", () => {
      const utils = new ConfigUtils([], { Env: {} });
      expect(
        utils.GetUnknownRoles(GetCustomEntityTemplate("ExtensionEntity").definition),
      ).toEqual([]);
    });
  });
});
