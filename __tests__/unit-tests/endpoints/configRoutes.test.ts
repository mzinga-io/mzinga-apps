import { describe, expect, it, jest } from "@jest/globals";
import type { Express } from "express";
import {
  IsDebugHooksEnabled,
  RegisterConfigRoutes,
} from "../../../src/endpoints/configRoutes";
import { MZingaLogger } from "../../../src/utils/MZingaLogger";

jest.mock("../../../src/utils/MZingaLogger", () => ({
  MZingaLogger: {
    Instance: { info: jest.fn(), warn: jest.fn(), debug: jest.fn() },
  },
}));

const fakeApp = () => {
  const routes: { method: string; path: string }[] = [];
  const app = {
    use: jest.fn((path: string) => routes.push({ method: "use", path })),
    get: jest.fn((path: string) => routes.push({ method: "get", path })),
  };
  return { app: app as unknown as Express, routes };
};

describe("config routes", () => {
  describe("IsDebugHooksEnabled", () => {
    it("is off unless explicitly enabled", () => {
      expect(IsDebugHooksEnabled({})).toBe(false);
      expect(IsDebugHooksEnabled({ DEBUG_HOOKS_ENABLED: "false" })).toBe(false);
      expect(IsDebugHooksEnabled({ DEBUG_HOOKS_ENABLED: "true" })).toBe(true);
      expect(IsDebugHooksEnabled({ DEBUG_HOOKS_ENABLED: "1" })).toBe(true);
    });
  });

  describe("RegisterConfigRoutes", () => {
    it("registers nothing by default: /configs/custom-collections is gone", () => {
      const { app, routes } = fakeApp();
      RegisterConfigRoutes(app, {});
      expect(routes).toEqual([]);
    });

    it("registers the debug hooks routes when enabled", () => {
      const { app, routes } = fakeApp();
      RegisterConfigRoutes(app, { DEBUG_HOOKS_ENABLED: "true" });
      expect(routes.map((r) => r.path)).toEqual([
        "/debug/hooks/:collection/:field/:hook",
        "/debug/hooks/:collection/:hook",
      ]);
    });

    it("warns that CUSTOM_COLLECTIONS_CONFIG_ACCESS no longer does anything", () => {
      const { app } = fakeApp();
      RegisterConfigRoutes(app, {
        CUSTOM_COLLECTIONS_CONFIG_ACCESS: "internal",
      });
      expect(MZingaLogger.Instance.warn).toHaveBeenCalledWith(
        expect.stringContaining(
          "CUSTOM_COLLECTIONS_CONFIG_ACCESS is no longer used",
        ),
      );
    });
  });
});
