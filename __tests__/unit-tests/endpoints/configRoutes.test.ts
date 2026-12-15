import { describe, expect, it, jest } from "@jest/globals";
import type { Express, Request, Response } from "express";
import {
  CustomCollectionsHandler,
  GetCustomCollectionsAccess,
  IsDebugHooksEnabled,
  IsInternalRequest,
  RegisterConfigRoutes,
} from "../../../src/endpoints/configRoutes";

jest.mock("../../../src/utils/MZingaLogger", () => ({
  MZingaLogger: {
    Instance: { info: jest.fn(), warn: jest.fn(), debug: jest.fn() },
  },
}));

const request = (
  remoteAddress: string,
  headers: Record<string, string> = {},
): Request => ({ socket: { remoteAddress }, headers }) as unknown as Request;

const response = () => {
  const res = { json: jest.fn() };
  return res as unknown as Response & { json: jest.Mock };
};

const fakeApp = () => {
  const routes: { method: string; path: string }[] = [];
  const app = {
    use: jest.fn((path: string) => routes.push({ method: "use", path })),
    get: jest.fn((path: string) => routes.push({ method: "get", path })),
  };
  return { app: app as unknown as Express, routes };
};

describe("config routes", () => {
  describe("GetCustomCollectionsAccess", () => {
    it("is public by default, as before", () => {
      expect(GetCustomCollectionsAccess({})).toBe("public");
      expect(
        GetCustomCollectionsAccess({ CUSTOM_COLLECTIONS_CONFIG_ACCESS: "" }),
      ).toBe("public");
    });

    it("accepts internal in any case", () => {
      expect(
        GetCustomCollectionsAccess({
          CUSTOM_COLLECTIONS_CONFIG_ACCESS: " Internal ",
        }),
      ).toBe("internal");
    });

    it("falls back to public on an unknown value", () => {
      expect(
        GetCustomCollectionsAccess({
          CUSTOM_COLLECTIONS_CONFIG_ACCESS: "private",
        }),
      ).toBe("public");
    });
  });

  describe("IsDebugHooksEnabled", () => {
    it("is off unless explicitly enabled", () => {
      expect(IsDebugHooksEnabled({})).toBe(false);
      expect(IsDebugHooksEnabled({ DEBUG_HOOKS_ENABLED: "false" })).toBe(false);
      expect(IsDebugHooksEnabled({ DEBUG_HOOKS_ENABLED: "true" })).toBe(true);
      expect(IsDebugHooksEnabled({ DEBUG_HOOKS_ENABLED: "1" })).toBe(true);
    });
  });

  describe("IsInternalRequest", () => {
    it("accepts loopback peers without proxy headers", () => {
      expect(IsInternalRequest(request("127.0.0.1"))).toBe(true);
      expect(IsInternalRequest(request("::1"))).toBe(true);
      expect(IsInternalRequest(request("::ffff:127.0.0.1"))).toBe(true);
    });

    it("rejects other peers, such as the ingress controller", () => {
      expect(IsInternalRequest(request("10.1.5.82"))).toBe(false);
      expect(IsInternalRequest(request("::ffff:10.1.5.82"))).toBe(false);
      expect(IsInternalRequest(request(""))).toBe(false);
    });

    it("rejects loopback requests relayed by a proxy in the pod", () => {
      for (const header of [
        "x-forwarded-for",
        "x-real-ip",
        "forwarded",
        "x-envoy-external-address",
      ]) {
        expect(
          IsInternalRequest(request("127.0.0.6", { [header]: "203.0.113.7" })),
        ).toBe(false);
      }
    });
  });

  describe("CustomCollectionsHandler", () => {
    const configs = [{ slug: "products" }];

    it("answers everyone when public", async () => {
      const res = response();
      const next = jest.fn();
      await CustomCollectionsHandler("public", async () => configs)(
        request("10.1.5.82", { "x-forwarded-for": "203.0.113.7" }),
        res,
        next,
      );
      expect(res.json).toHaveBeenCalledWith(configs);
      expect(next).not.toHaveBeenCalled();
    });

    it("answers in-pod requests when internal", async () => {
      const res = response();
      const next = jest.fn();
      await CustomCollectionsHandler("internal", async () => configs)(
        request("127.0.0.1"),
        res,
        next,
      );
      expect(res.json).toHaveBeenCalledWith(configs);
    });

    it("falls through like an unknown route for outside requests when internal", async () => {
      const res = response();
      const next = jest.fn();
      const load = jest.fn(async () => configs);
      await CustomCollectionsHandler("internal", load)(
        request("10.1.5.82", { "x-forwarded-for": "203.0.113.7" }),
        res,
        next,
      );
      expect(next).toHaveBeenCalledWith();
      expect(res.json).not.toHaveBeenCalled();
      expect(load).not.toHaveBeenCalled();
    });

    it("passes load errors to Express", async () => {
      const next = jest.fn();
      const error = new Error("boom");
      await CustomCollectionsHandler("public", async () => {
        throw error;
      })(request("127.0.0.1"), response(), next);
      expect(next).toHaveBeenCalledWith(error);
    });
  });

  describe("RegisterConfigRoutes", () => {
    it("registers only the custom collections route by default", () => {
      const { app, routes } = fakeApp();
      RegisterConfigRoutes(app, async () => [], {});
      expect(routes).toEqual([
        { method: "get", path: "/configs/custom-collections" },
      ]);
    });

    it("registers the debug hooks routes when enabled", () => {
      const { app, routes } = fakeApp();
      RegisterConfigRoutes(app, async () => [], {
        DEBUG_HOOKS_ENABLED: "true",
      });
      expect(routes.map((r) => r.path)).toEqual([
        "/debug/hooks/:collection/:field/:hook",
        "/debug/hooks/:collection/:hook",
        "/configs/custom-collections",
      ]);
    });
  });
});
