import type { PayloadRequest } from "mzinga/types";
import { AccessUtils, Roles } from "../../../src/utils/AccessUtils";
import { RolesUtils } from "../../../src/utils/RolesUtils";

const withRoles = (roles?: string[], id = "user-1") =>
  ({
    req: { user: roles ? { id, roles } : undefined } as PayloadRequest,
  }) as any;

describe("utils", () => {
  describe("AccessUtils roles", () => {
    const access = new AccessUtils();
    const originalEnv = { ...process.env };

    afterEach(() => {
      process.env = { ...originalEnv };
    });

    describe("ParseRoles", () => {
      it("trims, drops empty values and duplicates", () => {
        expect(AccessUtils.ParseRoles(" admin, editor ,,admin", [])).toEqual([
          "admin",
          "editor",
        ]);
      });
      it("returns the fallback for missing or empty values", () => {
        expect(AccessUtils.ParseRoles(undefined, ["x"])).toEqual(["x"]);
        expect(AccessUtils.ParseRoles(" , ", ["x"])).toEqual(["x"]);
      });
    });

    describe("GetIsStaff / GetEdit", () => {
      it("allows admin and editor by default", () => {
        expect(access.GetIsStaff(withRoles([Roles.Admin]))).toBe(true);
        expect(access.GetIsStaff(withRoles([Roles.Editor]))).toBe(true);
      });
      it("denies public, mzinga-owner and anonymous users", () => {
        expect(access.GetIsStaff(withRoles([Roles.Public]))).toBe(false);
        expect(access.GetIsStaff(withRoles([Roles.MzingaOwner]))).toBe(false);
        expect(access.GetIsStaff(withRoles())).toBe(false);
        expect(access.GetIsStaff(withRoles([]))).toBe(false);
      });
      it("GetEdit uses the staff check for create, update and delete", () => {
        const edit = access.GetEdit();
        for (const op of ["create", "update", "delete"]) {
          expect(edit[op](withRoles([Roles.Editor]))).toBe(true);
          expect(edit[op](withRoles([Roles.Public]))).toBe(false);
        }
      });
      it("follows PAYLOAD_PUBLIC_CONTENT_WRITE_ROLES", () => {
        process.env.PAYLOAD_PUBLIC_CONTENT_WRITE_ROLES = "admin,editor,public";
        expect(access.GetEdit().create(withRoles([Roles.Public]))).toBe(true);
        process.env.PAYLOAD_PUBLIC_CONTENT_WRITE_ROLES = "admin";
        expect(access.GetEdit().create(withRoles([Roles.Editor]))).toBe(false);
      });
      it("field-level staff check matches the collection-level one", () => {
        expect(
          access.GetIsStaffFieldLevelAccess(withRoles([Roles.Editor])),
        ).toBe(true);
        expect(
          access.GetIsStaffFieldLevelAccess(withRoles([Roles.Public])),
        ).toBe(false);
      });
    });

    describe("GetCanAccessAdminPanel", () => {
      it("allows admin, editor and mzinga-owner by default", () => {
        for (const role of [Roles.Admin, Roles.Editor, Roles.MzingaOwner]) {
          expect(access.GetCanAccessAdminPanel(withRoles([role]))).toBe(true);
        }
      });
      it("denies public and anonymous users", () => {
        expect(access.GetCanAccessAdminPanel(withRoles([Roles.Public]))).toBe(
          false,
        );
        expect(access.GetCanAccessAdminPanel(withRoles())).toBe(false);
      });
      it("follows PAYLOAD_PUBLIC_ADMIN_PANEL_ROLES", () => {
        process.env.PAYLOAD_PUBLIC_ADMIN_PANEL_ROLES = "admin";
        expect(access.GetCanAccessAdminPanel(withRoles([Roles.Editor]))).toBe(
          false,
        );
      });
    });

    describe("GetIsAdminOrOwnerBy", () => {
      const owners = access.GetIsAdminOrOwnerBy();
      it("gives admins full access", () => {
        expect(owners.read(withRoles([Roles.Admin]))).toBe(true);
        expect(owners.create(withRoles([Roles.Admin]))).toBe(true);
      });
      it("limits mzinga-owner to records it owns", () => {
        expect(owners.create(withRoles([Roles.MzingaOwner]))).toBe(true);
        expect(owners.read(withRoles([Roles.MzingaOwner], "owner-1"))).toEqual(
          { by: { equals: "owner-1" } },
        );
        expect(owners.delete(withRoles([Roles.MzingaOwner], "owner-1"))).toEqual(
          { by: { equals: "owner-1" } },
        );
      });
      it("denies other logged-in users and anonymous users", () => {
        for (const op of ["create", "read", "update", "delete"]) {
          expect(owners[op](withRoles([Roles.Public]))).toBe(false);
          expect(owners[op](withRoles([Roles.Editor]))).toBe(false);
          expect(owners[op](withRoles())).toBe(false);
        }
      });
      it("keeps unlock admin-only", () => {
        expect(owners.unlock(withRoles([Roles.MzingaOwner]))).toBeFalsy();
      });
    });

    describe("GetReadPublished", () => {
      const read = access.GetReadPublished([
        access.GetIsPrivateWhere(),
      ]).read;
      it("lets staff read everything, drafts included", () => {
        expect(read(withRoles([Roles.Editor]))).toBe(true);
      });
      it("limits other logged-in users to published records", () => {
        expect(read(withRoles([Roles.Public]))).toEqual({
          _status: { equals: "published" },
        });
      });
      it("adds the anonymous conditions for anonymous users", () => {
        expect(read(withRoles())).toEqual({
          and: [{ _status: { equals: "published" } }, access.GetIsPrivateWhere()],
        });
      });
    });
  });

  describe("RolesUtils de-duplication", () => {
    it("drops duplicates between additional and default roles", () => {
      expect(
        RolesUtils.GetRolesFieldOptions(
          { PAYLOAD_PUBLIC_ADDITIONAL_ROLES: "editor, approver" },
          ["admin", "editor"],
        ),
      ).toEqual(["editor", "approver", "admin"]);
    });
  });
});
