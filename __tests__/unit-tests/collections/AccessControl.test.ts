import type { FieldBase } from "mzinga/types";
import Owners from "../../../src/collections/Owners";
import Users from "../../../src/collections/Users";
import { ByField } from "../../../src/fields";
import { ConfigUtils } from "../../../src/utils";

const withRoles = (roles?: string[], id = "user-1") =>
  ({ req: { user: roles ? { id, roles } : undefined } }) as any;

const findField = (fields: any[], name: string) =>
  fields.find((f) => f.name === name);

describe("access control", () => {
  describe("Users", () => {
    it("refers to the roles collection, never populated", () => {
      const roles = findField(Users.fields, "roles");
      expect(roles.type).toBe("relationship");
      expect(roles.relationTo).toBe("roles");
      expect(roles.hasMany).toBe(true);
      expect(roles.maxDepth).toBe(0);
      expect(roles.saveToJWT).toBe(true);
      expect(roles.defaultValue()).toEqual(["public"]);
    });
    it("limits the admin panel to staff roles", () => {
      expect(Users.access.admin(withRoles(["editor"]))).toBe(true);
      expect(Users.access.admin(withRoles(["mzinga-owner"]))).toBe(true);
      expect(Users.access.admin(withRoles(["public"]))).toBe(false);
      expect(Users.access.admin(withRoles())).toBe(false);
    });
    it.each(["enableAPIKey", "apiKey", "apiKeyIndex"])(
      "lets only admins create or update %s",
      (name) => {
        const field = findField(Users.fields, name) as FieldBase;
        expect(field.access.create(withRoles(["admin"]))).toBe(true);
        expect(field.access.update(withRoles(["admin"]))).toBe(true);
        expect(field.access.create(withRoles(["editor"]))).toBeFalsy();
        expect(field.access.update(withRoles(["public"]))).toBeFalsy();
        // Not even their own key, unless self-service is configured.
        expect(
          field.access.update({ ...withRoles(["editor"]), id: "user-1" }),
        ).toBeFalsy();
      },
    );

    describe("PAYLOAD_PUBLIC_API_KEY_SELF_SERVICE_ROLES", () => {
      const originalEnv = { ...process.env };
      const access = (name: string, roles: string[], id?: string) =>
        (findField(Users.fields, name) as FieldBase).access.update({
          ...withRoles(roles),
          id,
        });

      beforeEach(() => {
        process.env.PAYLOAD_PUBLIC_API_KEY_SELF_SERVICE_ROLES = "editor";
      });
      afterEach(() => {
        process.env = { ...originalEnv };
      });

      it.each(["enableAPIKey", "apiKey", "apiKeyIndex"])(
        "lets a listed role update its own %s",
        (name) => {
          expect(access(name, ["editor"], "user-1")).toBe(true);
        },
      );
      it("doesn't let a listed role update another user's key", () => {
        expect(access("apiKey", ["editor"], "user-2")).toBe(false);
      });
      it("doesn't let a listed role set a key when creating a user", () => {
        const field = findField(Users.fields, "apiKey") as FieldBase;
        expect(field.access.create(withRoles(["editor"]))).toBe(false);
      });
      it("doesn't apply to roles that aren't listed", () => {
        expect(access("apiKey", ["public"], "user-1")).toBe(false);
      });
      it("still lets admins update any user's key", () => {
        expect(access("apiKey", ["admin"], "user-2")).toBe(true);
      });
    });
  });

  describe("Owners collections", () => {
    it.each(Object.keys(Owners))(
      "%s: only admin and mzinga-owner can create",
      (key) => {
        const collection = Owners[key];
        expect(collection.access.create(withRoles(["mzinga-owner"]))).toBe(
          true,
        );
        expect(collection.access.create(withRoles(["admin"]))).toBe(true);
        expect(collection.access.create(withRoles(["public"]))).toBe(false);
        expect(collection.access.read(withRoles(["public"]))).toBe(false);
      },
    );
  });

  describe("ByField", () => {
    it("lets only admins set the owner on create", () => {
      const field = ByField.Get() as FieldBase;
      expect(field.access.create(withRoles(["admin"]))).toBe(true);
      expect(field.access.create(withRoles(["mzinga-owner"]))).toBeFalsy();
    });
  });

  describe("Forms plugin defaults", () => {
    const utils = new ConfigUtils([], { Env: {} });
    it("forms: staff write, others read published only", () => {
      const forms = utils.GetDefaultFormsAccess();
      expect(forms.create(withRoles(["editor"]))).toBe(true);
      expect(forms.update(withRoles(["public"]))).toBe(false);
      expect(forms.read(withRoles(["editor"]))).toBe(true);
      expect(forms.read(withRoles(["public"]))).toEqual({
        _status: { equals: "published" },
      });
      const anonymous = forms.read(withRoles()) as any;
      expect(anonymous.and[0]).toEqual({ _status: { equals: "published" } });
      expect(anonymous.and).toHaveLength(3);
    });
    it("form submissions: anyone submits, only staff read or delete, nobody updates", () => {
      const submissions = utils.GetDefaultFormSubmissionsAccess();
      expect(submissions.create()).toBe(true);
      expect(submissions.read(withRoles(["editor"]))).toBe(true);
      expect(submissions.read(withRoles(["public"]))).toBe(false);
      expect(submissions.delete(withRoles(["public"]))).toBe(false);
      expect(submissions.update()).toBe(false);
    });
  });

  describe("ConfigUtils.TransformToField on nested fields", () => {
    const utils = new ConfigUtils([], { Env: {} });
    it("converts safeAccess inside groups, arrays and rows", () => {
      const staffOnly = {
        read: "({ req }) => req.user?.roles?.includes('editor')",
      };
      const result = utils.TransformToField({
        name: "details",
        type: "group",
        fields: [
          { name: "secret", type: "text", safeAccess: staffOnly },
          {
            name: "items",
            type: "array",
            fields: [
              {
                type: "row",
                fields: [
                  { name: "cost", type: "number", safeAccess: staffOnly },
                ],
              },
            ],
          },
        ],
      } as any) as any;
      const secret = result.fields[0];
      expect(secret.safeAccess).toBeUndefined();
      expect(secret.access.read(withRoles(["editor"]))).toBe(true);
      expect(secret.access.read(withRoles(["public"]))).toBe(false);
      const cost = result.fields[1].fields[0].fields[0];
      expect(cost.safeAccess).toBeUndefined();
      expect(typeof cost.access.read).toBe("function");
    });
    it("does not add the top-level rich text serialization hook to nested rich text", () => {
      const result = utils.TransformToField({
        name: "details",
        type: "group",
        fields: [{ name: "body", type: "richText" }],
      } as any) as any;
      expect(result.fields[0].hooks).toBeUndefined();
    });
  });
});
