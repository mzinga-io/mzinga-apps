import { AccessUtils, Roles } from "../../../src/utils/AccessUtils";
import { MZingaLogger } from "../../../src/utils/MZingaLogger";
import {
  BUILT_IN_ROLES,
  LEGACY_ROLE_LISTS,
  MigrateRolesFromEnvironment,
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
          "pipelines-admin",
          "public",
          "integration",
        ]),
      );
      expect(RolesRegistry.IsKnown("finance")).toBe(false);
    });

    it("keeps a new role when a read that began before it ends later", async () => {
      const answers: ((docs: any[]) => void)[] = [];
      const payload = {
        collections: { roles: {} },
        find: () =>
          new Promise((resolve) => {
            answers.push((docs) => resolve({ docs }));
          }),
      };
      const older = RolesRegistry.Refresh(payload);
      const newer = RolesRegistry.Refresh(payload);
      answers[1]([{ id: "finance" }]);
      await newer;
      answers[0]([]);
      await older;
      expect(RolesRegistry.IsKnown("finance")).toBe(true);
      // The next one counts again.
      const next = RolesRegistry.Refresh(payload);
      answers[2]([]);
      await next;
      expect(RolesRegistry.IsKnown("finance")).toBe(false);
    });

    it("ignores PAYLOAD_PUBLIC_ADDITIONAL_ROLES: only the roles collection counts", () => {
      process.env.PAYLOAD_PUBLIC_ADDITIONAL_ROLES = " finance , ";
      expect(RolesRegistry.IsKnown("finance")).toBe(false);
      expect(RolesRegistry.Known()).not.toContain("finance");
      RolesRegistry.SetCustomRoles([{ id: "finance" }]);
      expect(RolesRegistry.IsKnown("finance")).toBe(true);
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
          ["admin", "editor", "mzinga-owner", "pipelines-admin"].sort(),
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

      it("ignores the 1.x environment lists", () => {
        process.env.PAYLOAD_PUBLIC_CONTENT_WRITE_ROLES = "admin,writer";
        process.env.PAYLOAD_PUBLIC_ADMIN_PANEL_ROLES = "admin,reviewer";
        process.env.PAYLOAD_PUBLIC_API_KEY_SELF_SERVICE_ROLES = "bot-owner";
        RolesRegistry.SetCustomRoles([{ id: "writer", contentWrite: true }]);
        expect(access.GetIsStaff(withRoles([Roles.Editor]))).toBe(true);
        expect(access.GetIsStaff(withRoles(["writer"]))).toBe(true);
        expect(access.GetCanAccessAdminPanel(withRoles([Roles.Editor]))).toBe(
          true,
        );
        expect(access.GetCanAccessAdminPanel(withRoles(["reviewer"]))).toBe(
          false,
        );
        expect(AccessUtils.GetAPIKeySelfServiceRoles()).toEqual([]);
      });
    });

    describe("Seed", () => {
      it("gives the built-in admin a capability that a new release adds", async () => {
        const payload = fakePayload();
        await RolesRegistry.Seed(payload);
        for (const doc of Array.from(payload.store.values()) as any[]) {
          delete doc.pipelines;
        }
        await RolesRegistry.Seed(payload);
        expect(payload.store.get("admin").pipelines).toBe(true);
        expect(payload.store.get("pipelines-admin").pipelines).toBe(true);
        expect(payload.store.get("editor").pipelines).not.toBe(true);
      });

      it("takes over a custom role that has the name of a new built-in role, and says so", async () => {
        const warn = jest.fn();
        const logger = jest
          .spyOn(MZingaLogger, "Instance", "get")
          .mockReturnValue({ warn, info: jest.fn(), error: jest.fn() } as any);
        const payload = fakePayload();
        await RolesRegistry.Seed(payload);
        payload.store.set("pipelines-admin", {
          id: "pipelines-admin",
          label: "Ours",
          contentWrite: true,
        });
        await RolesRegistry.Seed(payload);
        expect(payload.store.get("pipelines-admin")).toMatchObject({
          builtIn: true,
          contentWrite: false,
          pipelines: true,
        });
        expect(warn).toHaveBeenCalledTimes(1);
        expect(warn.mock.calls[0][0]).toContain('"pipelines-admin"');
        logger.mockRestore();
      });

      it("creates the built-in roles once, and only those", async () => {
        process.env.PAYLOAD_PUBLIC_ADDITIONAL_ROLES = "finance,editor";
        const payload = fakePayload();
        await RolesRegistry.Seed(payload);
        expect(Array.from(payload.store.keys()).sort()).toEqual(
          Object.keys(BUILT_IN_ROLES).sort(),
        );
        expect(payload.store.get("admin")).toMatchObject({
          builtIn: true,
          adminPanel: true,
          contentWrite: true,
        });
        for (const call of payload.create.mock.calls) {
          expect(call[0].context).toEqual({ rolesSeed: true });
          expect(call[0].overrideAccess).toBe(true);
        }
        payload.create.mockClear();
        await RolesRegistry.Seed(payload);
        expect(payload.create).not.toHaveBeenCalled();
        expect(payload.update).not.toHaveBeenCalled();
      });

      it("restores built-in capabilities changed in the database", async () => {
        const payload = fakePayload([
          {
            id: "public",
            builtIn: true,
            adminPanel: true,
            contentWrite: false,
            apiKeySelfService: false,
          },
        ]);
        await RolesRegistry.Seed(payload);
        expect(payload.update).toHaveBeenCalledWith(
          expect.objectContaining({
            id: "public",
            context: { rolesSeed: true },
          }),
        );
        expect(payload.store.get("public").adminPanel).toBe(false);
      });

      it("writes the texts in every language, also of roles from before", async () => {
        const payload: any = fakePayload();
        await RolesRegistry.Seed(payload);
        const texts = new Map<string, any>(
          Object.entries(BUILT_IN_ROLES).map(([id, role]) => [
            id,
            {
              label: { en: role.label },
              description: { en: role.description },
            },
          ]),
        );
        payload.config = { localization: { localeCodes: ["en", "it"] } };
        payload.find.mockImplementation(async ({ locale }: any) => ({
          docs: Array.from(payload.store.values()).map((doc: any) =>
            locale === "all" ? { ...doc, ...texts.get(doc.id) } : doc,
          ),
        }));
        payload.update.mockImplementation(async ({ id, data, locale }: any) => {
          for (const field of ["label", "description"]) {
            texts.get(id)[field][locale] = data[field];
          }
        });
        payload.update.mockClear();
        await RolesRegistry.Seed(payload);
        expect(payload.update).toHaveBeenCalledTimes(texts.size);
        expect(texts.get("admin").label).toEqual({ en: "Admin", it: "Admin" });
        for (const [{ context, locale }] of payload.update.mock.calls) {
          expect([context, locale]).toEqual([{ rolesSeed: true }, "it"]);
        }
        payload.update.mockClear();
        await RolesRegistry.Seed(payload);
        expect(payload.update).not.toHaveBeenCalled();
      });

      it("does nothing when the collection isn't configured", async () => {
        const payload = { ...fakePayload(), collections: {} };
        await RolesRegistry.Seed(payload);
        expect(payload.find).not.toHaveBeenCalled();
      });
    });

    it("Start retries seeding when the first writes fail", async () => {
      const payload = fakePayload();
      payload.create.mockRejectedValueOnce(
        new Error(
          "Unable to acquire IX lock on '{Collection : mzinga.roles}' within 5ms",
        ),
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
        await RolesRegistry.Start(payload, {
          ROLES_REFRESH_INTERVAL_MS: "1000",
        });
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

    describe("Start: 1.x environment lists", () => {
      let warn: jest.SpyInstance;
      beforeEach(() => {
        jest
          .spyOn(MZingaLogger.Instance, "info")
          .mockImplementation(() => undefined);
        warn = jest
          .spyOn(MZingaLogger.Instance, "warn")
          .mockImplementation(() => undefined);
      });
      afterEach(() => {
        jest.restoreAllMocks();
      });
      const noLongerRead = () =>
        warn.mock.calls.filter((call) =>
          String(call[0]).includes("no longer read"),
        );

      it.each(Object.keys(LEGACY_ROLE_LISTS))(
        "warns once that %s is no longer read",
        async (name) => {
          await RolesRegistry.Start(fakePayload(), { [name]: "finance" });
          expect(noLongerRead()).toHaveLength(1);
          expect(noLongerRead()[0][0]).toContain(`${name} is no longer read`);
        },
      );
      it("names every variable still set in one warning", async () => {
        await RolesRegistry.Start(fakePayload(), {
          PAYLOAD_PUBLIC_ADDITIONAL_ROLES: "finance",
          PAYLOAD_PUBLIC_CONTENT_WRITE_ROLES: "admin,editor",
        });
        expect(noLongerRead()).toHaveLength(1);
        expect(noLongerRead()[0][0]).toContain(
          "PAYLOAD_PUBLIC_ADDITIONAL_ROLES, PAYLOAD_PUBLIC_CONTENT_WRITE_ROLES are no longer read",
        );
      });
      it("doesn't warn when none is set, or they are empty", async () => {
        await RolesRegistry.Start(fakePayload(), {});
        await RolesRegistry.Start(fakePayload(), {
          PAYLOAD_PUBLIC_ADMIN_PANEL_ROLES: " , ",
          PAYLOAD_PUBLIC_ADDITIONAL_ROLES: "",
        });
        expect(noLongerRead()).toHaveLength(0);
      });
    });

    describe("MigrateRolesFromEnvironment", () => {
      const access = new AccessUtils();
      let warn: jest.SpyInstance;
      const builtIns = () =>
        Object.entries(BUILT_IN_ROLES).map(([id, role]) => ({
          id,
          builtIn: true,
          ...role.capabilities,
        }));
      const warnings = () => warn.mock.calls.map((call) => String(call[0]));

      beforeEach(() => {
        warn = jest
          .spyOn(MZingaLogger.Instance, "warn")
          .mockImplementation(() => undefined);
      });
      afterEach(() => {
        jest.restoreAllMocks();
      });

      it("creates the listed roles with the capability each list granted", async () => {
        const payload = fakePayload(builtIns());
        const summary = await MigrateRolesFromEnvironment(payload, {
          PAYLOAD_PUBLIC_ADDITIONAL_ROLES: " finance , reviewer",
          PAYLOAD_PUBLIC_ADMIN_PANEL_ROLES:
            "admin,editor,mzinga-owner,reviewer",
          PAYLOAD_PUBLIC_CONTENT_WRITE_ROLES: "admin,editor,writer,reviewer",
          PAYLOAD_PUBLIC_API_KEY_SELF_SERVICE_ROLES: "bot-owner",
        });
        const none = {
          adminPanel: false,
          contentWrite: false,
          apiKeySelfService: false,
          auditRead: false,
          pipelines: false,
        };
        expect(payload.store.get("finance")).toEqual({
          id: "finance",
          label: "finance",
          ...none,
        });
        expect(payload.store.get("reviewer")).toEqual({
          id: "reviewer",
          label: "reviewer",
          ...none,
          adminPanel: true,
          contentWrite: true,
        });
        expect(payload.store.get("writer")).toEqual({
          id: "writer",
          label: "writer",
          ...none,
          contentWrite: true,
        });
        expect(payload.store.get("bot-owner")).toEqual({
          id: "bot-owner",
          label: "bot-owner",
          ...none,
          apiKeySelfService: true,
        });
        expect(payload.create).toHaveBeenCalledTimes(4);
        for (const call of payload.create.mock.calls as any[]) {
          expect(call[0]).toMatchObject({
            collection: "roles",
            overrideAccess: true,
            context: { rolesSeed: true },
          });
        }
        expect(payload.update).not.toHaveBeenCalled();
        expect(warn).not.toHaveBeenCalled();
        expect(summary).toBe("4 role(s) created, 0 updated");
      });

      it("leaves built-in roles alone", async () => {
        const payload = fakePayload(builtIns());
        const before = JSON.stringify(Array.from(payload.store.entries()));
        const summary = await MigrateRolesFromEnvironment(payload, {
          PAYLOAD_PUBLIC_ADDITIONAL_ROLES: "editor,public",
          PAYLOAD_PUBLIC_ADMIN_PANEL_ROLES: "admin,editor,mzinga-owner,public",
          PAYLOAD_PUBLIC_CONTENT_WRITE_ROLES: "admin,editor,integration",
          PAYLOAD_PUBLIC_API_KEY_SELF_SERVICE_ROLES: "editor",
        });
        expect(payload.create).not.toHaveBeenCalled();
        expect(payload.update).not.toHaveBeenCalled();
        expect(JSON.stringify(Array.from(payload.store.entries()))).toBe(
          before,
        );
        expect(summary).toBe("0 role(s) created, 0 updated, 3 warning(s)");
        // A capability a list gave a built-in role is lost: reported.
        expect(warnings()).toEqual([
          "[ROLES] PAYLOAD_PUBLIC_ADMIN_PANEL_ROLES gave the built-in role public adminPanel, which it doesn't have in apps 2.0: create a custom role with adminPanel and give it to those users",
          "[ROLES] PAYLOAD_PUBLIC_CONTENT_WRITE_ROLES gave the built-in role integration contentWrite, which it doesn't have in apps 2.0: create a custom role with contentWrite and give it to those users",
          "[ROLES] PAYLOAD_PUBLIC_API_KEY_SELF_SERVICE_ROLES gave the built-in role editor apiKeySelfService, which it doesn't have in apps 2.0: create a custom role with apiKeySelfService and give it to those users",
        ]);
        // Built-in capabilities stay fixed.
        expect(access.GetIsStaff(withRoles(["integration"]))).toBe(false);
        expect(access.GetCanAccessAdminPanel(withRoles(["public"]))).toBe(
          false,
        );
      });

      it("warns about built-in roles a list left out, which keep the capability", async () => {
        const payload = fakePayload(builtIns());
        const summary = await MigrateRolesFromEnvironment(payload, {
          PAYLOAD_PUBLIC_ADMIN_PANEL_ROLES: "admin,reviewer",
          PAYLOAD_PUBLIC_CONTENT_WRITE_ROLES: "admin",
          // No built-in role has apiKeySelfService: nothing to report.
          PAYLOAD_PUBLIC_API_KEY_SELF_SERVICE_ROLES: "bot-owner",
          // Only creates roles: nothing to report.
          PAYLOAD_PUBLIC_ADDITIONAL_ROLES: "finance",
        });
        expect(warnings()).toEqual([
          "[ROLES] PAYLOAD_PUBLIC_ADMIN_PANEL_ROLES left out editor, mzinga-owner, which keep adminPanel in apps 2.0",
          "[ROLES] PAYLOAD_PUBLIC_CONTENT_WRITE_ROLES left out editor, which keep contentWrite in apps 2.0",
        ]);
        expect(summary).toBe("3 role(s) created, 0 updated, 2 warning(s)");
        expect(access.GetIsStaff(withRoles([Roles.Editor]))).toBe(true);
      });

      it("skips ids that aren't valid role ids, with a warning", async () => {
        const payload = fakePayload(builtIns());
        const summary = await MigrateRolesFromEnvironment(payload, {
          PAYLOAD_PUBLIC_ADDITIONAL_ROLES: "Bad Name,finance,x",
          PAYLOAD_PUBLIC_API_KEY_SELF_SERVICE_ROLES: "Bot_Owner",
        });
        expect(payload.create).toHaveBeenCalledTimes(1);
        expect(payload.store.has("finance")).toBe(true);
        for (const id of ["Bad Name", "x", "Bot_Owner"]) {
          expect(payload.store.has(id)).toBe(false);
          expect(warnings()).toContain(
            `[ROLES] can't create role "${id}": use lowercase letters, digits and dashes`,
          );
        }
        expect(summary).toBe("1 role(s) created, 0 updated, 3 warning(s)");
      });

      it("updates an existing custom role only when a capability is missing", async () => {
        const payload = fakePayload([
          ...builtIns(),
          {
            id: "reviewer",
            label: "Reviewer",
            adminPanel: true,
            contentWrite: false,
            auditRead: true,
          },
          { id: "writer", label: "Writer", contentWrite: true },
          { id: "finance", label: "Finance" },
        ]);
        const summary = await MigrateRolesFromEnvironment(payload, {
          PAYLOAD_PUBLIC_ADDITIONAL_ROLES: "finance",
          PAYLOAD_PUBLIC_ADMIN_PANEL_ROLES:
            "admin,editor,mzinga-owner,reviewer",
          PAYLOAD_PUBLIC_CONTENT_WRITE_ROLES: "admin,editor,reviewer,writer",
        });
        expect(payload.create).not.toHaveBeenCalled();
        expect(payload.update).toHaveBeenCalledTimes(1);
        expect(payload.update).toHaveBeenCalledWith({
          collection: "roles",
          id: "reviewer",
          data: { adminPanel: true, contentWrite: true },
          overrideAccess: true,
          context: { rolesSeed: true },
        });
        // Other values and capabilities are kept.
        expect(payload.store.get("reviewer")).toMatchObject({
          label: "Reviewer",
          adminPanel: true,
          contentWrite: true,
          auditRead: true,
        });
        expect(summary).toBe("0 role(s) created, 1 updated");
      });

      it("is idempotent: a second run changes nothing", async () => {
        const payload = fakePayload(builtIns());
        const env = {
          PAYLOAD_PUBLIC_ADDITIONAL_ROLES: "finance",
          PAYLOAD_PUBLIC_ADMIN_PANEL_ROLES:
            "admin,editor,mzinga-owner,reviewer",
          PAYLOAD_PUBLIC_CONTENT_WRITE_ROLES: "admin,editor,reviewer",
          PAYLOAD_PUBLIC_API_KEY_SELF_SERVICE_ROLES: "bot-owner",
        };
        expect(await MigrateRolesFromEnvironment(payload, env)).toBe(
          "3 role(s) created, 0 updated",
        );
        const after = JSON.stringify(Array.from(payload.store.entries()));
        payload.create.mockClear();
        payload.update.mockClear();
        expect(await MigrateRolesFromEnvironment(payload, env)).toBe(
          "0 role(s) created, 0 updated",
        );
        expect(payload.create).not.toHaveBeenCalled();
        expect(payload.update).not.toHaveBeenCalled();
        expect(JSON.stringify(Array.from(payload.store.entries()))).toBe(after);
      });

      it("refreshes the registry, so the capabilities take effect at once", async () => {
        const payload = fakePayload(builtIns());
        expect(access.GetCanAccessAdminPanel(withRoles(["reviewer"]))).toBe(
          false,
        );
        expect(access.GetIsStaff(withRoles(["writer"]))).toBe(false);
        await MigrateRolesFromEnvironment(payload, {
          PAYLOAD_PUBLIC_ADDITIONAL_ROLES: "finance",
          PAYLOAD_PUBLIC_ADMIN_PANEL_ROLES:
            "admin,editor,mzinga-owner,reviewer",
          PAYLOAD_PUBLIC_CONTENT_WRITE_ROLES: "admin,editor,writer",
          PAYLOAD_PUBLIC_API_KEY_SELF_SERVICE_ROLES: "bot-owner",
        });
        expect(RolesRegistry.IsKnown("finance")).toBe(true);
        expect(access.GetCanAccessAdminPanel(withRoles(["reviewer"]))).toBe(
          true,
        );
        expect(access.GetIsStaff(withRoles(["reviewer"]))).toBe(false);
        expect(access.GetIsStaff(withRoles(["writer"]))).toBe(true);
        expect(AccessUtils.GetAPIKeySelfServiceRoles()).toEqual(["bot-owner"]);
        expect(access.GetIsStaff(withRoles(["finance"]))).toBe(false);
      });

      it("does nothing without the environment lists", async () => {
        const payload = fakePayload([
          ...builtIns(),
          { id: "finance", contentWrite: true },
        ]);
        const summary = await MigrateRolesFromEnvironment(payload, {
          PAYLOAD_PUBLIC_ADMIN_PANEL_ROLES: " , ",
        });
        expect(payload.create).not.toHaveBeenCalled();
        expect(payload.update).not.toHaveBeenCalled();
        expect(warn).not.toHaveBeenCalled();
        expect(summary).toBe("0 role(s) created, 0 updated");
        expect(await MigrateRolesFromEnvironment(payload, {})).toBe(
          "0 role(s) created, 0 updated",
        );
        // Still loads the existing custom roles.
        expect(RolesRegistry.CustomWith("contentWrite")).toEqual(["finance"]);
      });

      it("does nothing when the roles collection isn't configured", async () => {
        const payload = { ...fakePayload(), collections: {} };
        expect(
          await MigrateRolesFromEnvironment(payload, {
            PAYLOAD_PUBLIC_ADDITIONAL_ROLES: "finance",
          }),
        ).toBe("no roles collection");
        expect(payload.find).not.toHaveBeenCalled();
        expect(payload.create).not.toHaveBeenCalled();
      });
    });
  });
});
