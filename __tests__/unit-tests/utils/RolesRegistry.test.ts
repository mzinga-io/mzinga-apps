import { AccessUtils, Roles } from "../../../src/utils/AccessUtils";
import {
  BUILT_IN_ROLES,
  RolesRegistry,
} from "../../../src/utils/RolesRegistry";

const withRoles = (roles?: string[]) =>
  ({ req: { user: roles ? { id: "u1", roles } : undefined } }) as any;

/** Minimal in-memory Local API for the `roles` collection. */
const fakePayload = (docs: any[] = []) => {
  const store = new Map(docs.map((d) => [d.id, { ...d }]));
  return {
    store,
    collections: { roles: {} },
    find: jest.fn(async () => ({ docs: Array.from(store.values()) })),
    create: jest.fn(async ({ data }) => {
      store.set(data.id, { ...data });
      return data;
    }),
    update: jest.fn(async ({ id, data }) => {
      store.set(id, { ...store.get(id), ...data });
      return store.get(id);
    }),
  };
};

describe("utils", () => {
  describe("RolesRegistry", () => {
    const originalEnv = { ...process.env };

    afterEach(() => {
      process.env = { ...originalEnv };
      RolesRegistry.SetCustomRoles([]);
      RolesRegistry.Stop();
    });

    it("knows the built-in roles without loading anything", () => {
      expect(RolesRegistry.Known()).toEqual(
        expect.arrayContaining([
          "admin",
          "editor",
          "mzinga-owner",
          "public",
          "integration",
        ]),
      );
      expect(RolesRegistry.IsKnown("finance")).toBe(false);
    });

    it("knows PAYLOAD_PUBLIC_ADDITIONAL_ROLES before the seed ran", () => {
      expect(
        RolesRegistry.IsKnown("finance", {
          PAYLOAD_PUBLIC_ADDITIONAL_ROLES: " finance , ",
        }),
      ).toBe(true);
    });

    it("ignores records that try to redefine a built-in role", () => {
      RolesRegistry.SetCustomRoles([
        { id: "public", adminPanel: true, contentWrite: true },
        { id: "finance", contentWrite: true },
      ]);
      expect(RolesRegistry.CustomWith("adminPanel")).toEqual([]);
      expect(RolesRegistry.CustomWith("contentWrite")).toEqual(["finance"]);
    });

    describe("capabilities in AccessUtils", () => {
      const access = new AccessUtils();

      it("built-in defaults match the previous behavior", () => {
        expect(AccessUtils.GetContentWriteRoles().sort()).toEqual(
          ["admin", "editor"].sort(),
        );
        expect(AccessUtils.GetAdminPanelRoles().sort()).toEqual(
          ["admin", "editor", "mzinga-owner"].sort(),
        );
        expect(AccessUtils.GetAPIKeySelfServiceRoles()).toEqual([]);
      });

      it("adds custom roles that have the capability", () => {
        RolesRegistry.SetCustomRoles([
          { id: "reviewer", adminPanel: true },
          { id: "writer", adminPanel: true, contentWrite: true },
          { id: "bot-owner", apiKeySelfService: true },
        ]);
        expect(access.GetCanAccessAdminPanel(withRoles(["reviewer"]))).toBe(
          true,
        );
        expect(access.GetIsStaff(withRoles(["reviewer"]))).toBe(false);
        expect(access.GetIsStaff(withRoles(["writer"]))).toBe(true);
        expect(AccessUtils.GetAPIKeySelfServiceRoles()).toEqual(["bot-owner"]);
      });

      it("a role without capabilities grants nothing", () => {
        RolesRegistry.SetCustomRoles([{ id: "finance" }]);
        expect(access.GetIsStaff(withRoles(["finance"]))).toBe(false);
        expect(access.GetCanAccessAdminPanel(withRoles(["finance"]))).toBe(
          false,
        );
      });

      it("the deprecated environment lists still replace the built-in lists", () => {
        process.env.PAYLOAD_PUBLIC_CONTENT_WRITE_ROLES = "admin";
        RolesRegistry.SetCustomRoles([{ id: "writer", contentWrite: true }]);
        expect(access.GetIsStaff(withRoles([Roles.Editor]))).toBe(false);
        expect(access.GetIsStaff(withRoles(["writer"]))).toBe(true);
      });
    });

    describe("Seed", () => {
      it("creates the built-in roles and the additional roles once", async () => {
        const payload = fakePayload();
        const env = { PAYLOAD_PUBLIC_ADDITIONAL_ROLES: "finance,editor,Bad Name" };
        await RolesRegistry.Seed(payload, env);
        expect(Array.from(payload.store.keys()).sort()).toEqual(
          [...Object.keys(BUILT_IN_ROLES), "finance"].sort(),
        );
        expect(payload.store.get("admin")).toMatchObject({
          builtIn: true,
          adminPanel: true,
          contentWrite: true,
        });
        expect(payload.store.get("finance")).toMatchObject({
          label: "finance",
          adminPanel: false,
          contentWrite: false,
        });
        for (const call of payload.create.mock.calls) {
          expect(call[0].context).toEqual({ rolesSeed: true });
          expect(call[0].overrideAccess).toBe(true);
        }
        payload.create.mockClear();
        await RolesRegistry.Seed(payload, env);
        expect(payload.create).not.toHaveBeenCalled();
        expect(payload.update).not.toHaveBeenCalled();
      });

      it("restores built-in capabilities changed in the database", async () => {
        const payload = fakePayload([
          { id: "public", builtIn: true, adminPanel: true, contentWrite: false, apiKeySelfService: false },
        ]);
        await RolesRegistry.Seed(payload, {});
        expect(payload.update).toHaveBeenCalledWith(
          expect.objectContaining({ id: "public", context: { rolesSeed: true } }),
        );
        expect(payload.store.get("public").adminPanel).toBe(false);
      });

      it("does nothing when the collection isn't configured", async () => {
        const payload = { ...fakePayload(), collections: {} };
        await RolesRegistry.Seed(payload, {});
        expect(payload.find).not.toHaveBeenCalled();
      });
    });

    it("Start retries seeding when the first writes fail", async () => {
      const payload = fakePayload();
      payload.create
        .mockRejectedValueOnce(
          new Error("Unable to acquire IX lock on '{Collection : mzinga.roles}' within 5ms"),
        );
      await RolesRegistry.Start(payload, {}, { delayMs: 0 });
      expect(payload.store.get("editor")).toEqual(
        expect.objectContaining({ id: "editor", builtIn: true }),
      );
    });

    it("Start throws when seeding keeps failing", async () => {
      const payload = fakePayload();
      payload.create.mockRejectedValue(new Error("db down"));
      await expect(
        RolesRegistry.Start(payload, {}, { attempts: 2, delayMs: 0 }),
      ).rejects.toThrow("db down");
      expect(payload.find).toHaveBeenCalledTimes(2);
    });

    it("Start seeds, loads custom roles and refreshes periodically", async () => {
      jest.useFakeTimers();
      try {
        const payload = fakePayload([{ id: "writer", contentWrite: true }]);
        await RolesRegistry.Start(payload, { ROLES_REFRESH_INTERVAL_MS: "1000" });
        expect(RolesRegistry.CustomWith("contentWrite")).toEqual(["writer"]);
        payload.store.set("auditor", { id: "auditor", adminPanel: true });
        jest.advanceTimersByTime(1000);
        await Promise.resolve();
        await Promise.resolve();
        expect(RolesRegistry.CustomWith("adminPanel")).toEqual(["auditor"]);
      } finally {
        RolesRegistry.Stop();
        jest.useRealTimers();
      }
    });
  });
});
