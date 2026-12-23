import type { PayloadRequest } from "mzinga/types";
import { AccessUtils, Roles } from "../../../src/utils/AccessUtils";
import { RolesRegistry } from "../../../src/utils/RolesRegistry";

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
      RolesRegistry.SetCustomRoles([]);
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
      it("ignores PAYLOAD_PUBLIC_CONTENT_WRITE_ROLES (no longer read)", () => {
        process.env.PAYLOAD_PUBLIC_CONTENT_WRITE_ROLES = "admin,editor,public";
        expect(access.GetEdit().create(withRoles([Roles.Public]))).toBe(false);
        process.env.PAYLOAD_PUBLIC_CONTENT_WRITE_ROLES = "admin";
        expect(access.GetEdit().create(withRoles([Roles.Editor]))).toBe(true);
        expect(AccessUtils.GetContentWriteRoles().sort()).toEqual([
          "admin",
          "editor",
        ]);
      });
      it("lets custom roles with contentWrite write", () => {
        RolesRegistry.SetCustomRoles([
          { id: "writer", contentWrite: true },
          { id: "reader" },
        ]);
        expect(access.GetEdit().create(withRoles(["writer"]))).toBe(true);
        expect(access.GetEdit().create(withRoles(["reader"]))).toBe(false);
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
      it("ignores PAYLOAD_PUBLIC_ADMIN_PANEL_ROLES (no longer read)", () => {
        process.env.PAYLOAD_PUBLIC_ADMIN_PANEL_ROLES = "admin,public";
        expect(access.GetCanAccessAdminPanel(withRoles([Roles.Editor]))).toBe(
          true,
        );
        expect(access.GetCanAccessAdminPanel(withRoles([Roles.Public]))).toBe(
          false,
        );
      });
      it("lets custom roles with adminPanel in", () => {
        RolesRegistry.SetCustomRoles([{ id: "reviewer", adminPanel: true }]);
        expect(access.GetCanAccessAdminPanel(withRoles(["reviewer"]))).toBe(
          true,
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

    describe("pipelines", () => {
      const existing = access.GetIsPipelinesAdminOrOwnerAccess;
      beforeEach(() =>
        RolesRegistry.SetCustomRoles([
          { id: "integrator", pipelines: true },
          { id: "reviewer", adminPanel: true, contentWrite: true },
        ]),
      );
      it("gives admin and pipelines-admin every pipeline", () => {
        for (const role of [Roles.Admin, Roles.PipelinesAdmin]) {
          expect(access.GetIsPipelinesAdmin(withRoles([role]))).toBe(true);
          expect(access.GetCanUsePipelines(withRoles([role]))).toBe(true);
          expect(existing(withRoles([role], "u-1"))).toBe(true);
        }
      });
      it("limits custom roles with the capability to what they own", () => {
        expect(access.GetIsPipelinesAdmin(withRoles(["integrator"]))).toBe(
          false,
        );
        expect(access.GetCanUsePipelines(withRoles(["integrator"]))).toBe(true);
        expect(existing(withRoles(["integrator"], "u-1"))).toEqual({
          owner: { equals: "u-1" },
        });
      });
      it("denies everyone else and anonymous users", () => {
        for (const args of [
          withRoles([Roles.Editor], "u-1"),
          withRoles([Roles.MzingaOwner], "u-1"),
          withRoles([Roles.Public], "u-1"),
          withRoles([Roles.Integration], "u-1"),
          withRoles(["reviewer"], "u-1"),
          withRoles(),
        ]) {
          expect(access.GetIsPipelinesAdmin(args)).toBe(false);
          expect(access.GetCanUsePipelines(args)).toBe(false);
          expect(existing(args)).toBe(false);
        }
      });
      it("gives pipelines-admin nothing else", () => {
        const args = withRoles([Roles.PipelinesAdmin], "u-1");
        expect(access.GetIsAdmin(args)).toBe(false);
        expect(access.GetIsStaff(args)).toBe(false);
        expect(access.GetIsAdminOrOwner(args)).toBe(false);
        expect(AccessUtils.GetAuditReadRoles()).not.toContain(
          Roles.PipelinesAdmin,
        );
        expect(AccessUtils.GetAPIKeySelfServiceRoles()).not.toContain(
          Roles.PipelinesAdmin,
        );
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
});
