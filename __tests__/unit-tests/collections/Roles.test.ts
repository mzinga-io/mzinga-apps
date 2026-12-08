import Roles from "../../../src/collections/Roles";
import Users from "../../../src/collections/Users";
import { RolesRegistry } from "../../../src/utils/RolesRegistry";
import { RolesUtils } from "../../../src/utils/RolesUtils";

const admin = { id: "a1", roles: ["admin"] };
const editor = { id: "e1", roles: ["editor"] };
const field = (fields: any[], name: string) =>
  fields.find((f) => f.name === name);

const beforeChange = Roles.hooks.beforeChange[0] as any;
const beforeDelete = Roles.hooks.beforeDelete[0] as any;

/** Payload stub: `found` maps a collection slug to the docs `find` returns. */
const payloadWith = (found: { [slug: string]: any[] } = {}) => ({
  collections: { users: {}, customEntities: {}, roles: {} },
  find: jest.fn(async ({ collection }) => {
    const docs = found[collection] || [];
    return { docs, totalDocs: docs.length };
  }),
});

describe("collections", () => {
  describe("Roles", () => {
    afterEach(() => RolesRegistry.SetCustomRoles([]));

    it("only admins write; signed-in users read", () => {
      for (const op of ["create", "update", "delete"]) {
        expect(Roles.access[op]({ req: { user: admin } })).toBe(true);
        expect(Roles.access[op]({ req: { user: editor } })).toBeFalsy();
      }
      expect(Roles.access.read({ req: { user: editor } } as any)).toBe(true);
      expect(Roles.access.read({ req: {} } as any)).toBe(false);
    });

    it("validates the role name and makes it immutable", () => {
      const id = field(Roles.fields, "id");
      expect(id.validate("finance-team")).toBe(true);
      expect(id.validate("Finance")).not.toBe(true);
      expect(id.validate("x")).not.toBe(true);
      expect(id.validate("1abc")).not.toBe(true);
      expect(id.validate("has space")).not.toBe(true);
      expect(id.access.update()).toBe(false);
    });

    it("builtIn can't be set through the API", () => {
      const builtIn = field(Roles.fields, "builtIn");
      expect(builtIn.access.create()).toBe(false);
      expect(builtIn.access.update()).toBe(false);
    });

    describe("beforeChange", () => {
      it("refuses changes to a built-in role", () => {
        expect(() =>
          beforeChange({
            data: { label: "x" },
            operation: "update",
            originalDoc: { id: "admin", builtIn: true },
            req: { user: admin },
          }),
        ).toThrow("Built-in roles can't be changed.");
      });
      it("refuses to create a role with a built-in name", () => {
        expect(() =>
          beforeChange({
            data: { id: "public", label: "x" },
            operation: "create",
            req: { user: admin },
          }),
        ).toThrow('"public" is a built-in role.');
      });
      it("forces builtIn to false on custom roles, even through the Local API", () => {
        expect(
          beforeChange({
            data: { id: "finance", label: "Finance", builtIn: true },
            operation: "create",
            req: {},
          }),
        ).toMatchObject({ id: "finance", builtIn: false });
      });
      it("lets the startup seed write built-in roles", () => {
        const data = { label: "Admin", builtIn: true };
        expect(
          beforeChange({
            data,
            operation: "update",
            originalDoc: { id: "admin", builtIn: true },
            req: { context: { rolesSeed: true } },
          }),
        ).toBe(data);
      });
    });

    describe("beforeDelete", () => {
      it("refuses to delete a built-in role", async () => {
        await expect(
          beforeDelete({ id: "editor", req: { payload: payloadWith() } }),
        ).rejects.toThrow("Built-in roles can't be deleted.");
      });
      it("refuses to delete a role that is still used", async () => {
        const payload = payloadWith({
          users: [{ id: "u1" }, { id: "u2" }],
          customEntities: [
            { jsonDefinition: { json: { accessByRoles: { read: ["finance"] } } } },
            { jsonDefinition: { json: { accessByRoles: { read: ["other"] } } } },
          ],
        });
        await expect(
          beforeDelete({ id: "finance", req: { payload } }),
        ).rejects.toThrow(
          'The role "finance" is still used by 2 users, 1 custom entity definitions.',
        );
        expect(payload.find).toHaveBeenCalledWith(
          expect.objectContaining({
            collection: "users",
            where: { roles: { in: ["finance"] } },
          }),
        );
      });
      it("allows deleting an unused custom role", async () => {
        await expect(
          beforeDelete({ id: "finance", req: { payload: payloadWith() } }),
        ).resolves.toBeUndefined();
      });
    });
  });

  describe("Users roles", () => {
    const hook = field(Users.fields, "roles").hooks.beforeValidate[0];

    afterEach(() => RolesRegistry.SetCustomRoles([]));

    it("is the known-roles filter", () => {
      expect(hook).toBe(RolesUtils.FilterKnownRoles);
    });
    it("keeps known roles and removes duplicates", () => {
      RolesRegistry.SetCustomRoles([{ id: "finance" }]);
      expect(
        hook({ value: ["editor", "finance", "editor"], req: { user: admin } }),
      ).toEqual(["editor", "finance"]);
    });
    it("refuses unknown roles from a signed-in caller", () => {
      expect(() =>
        hook({ value: ["editor", "ghost"], req: { user: admin } }),
      ).toThrow("Unknown role(s): ghost.");
    });
    it("drops unknown roles on writes without a caller (SSO role sync)", () => {
      expect(hook({ value: ["editor", "ghost"], req: {} })).toEqual(["editor"]);
    });
    it("keeps the current roles when SSO sends only unknown roles", () => {
      expect(
        hook({ value: ["ghost"], req: {}, originalDoc: { roles: ["editor"] } }),
      ).toEqual(["editor"]);
      expect(hook({ value: ["ghost"], req: {} })).toEqual(["public"]);
    });
    it("accepts populated role objects", () => {
      expect(
        hook({ value: [{ id: "admin" }], req: { user: admin } }),
      ).toEqual(["admin"]);
    });
    it("leaves a missing value alone", () => {
      expect(hook({ value: undefined, req: {} })).toBeUndefined();
    });
  });
});
