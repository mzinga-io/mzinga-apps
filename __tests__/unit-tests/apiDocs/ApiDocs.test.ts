import express from "express";
import type { Server } from "http";
import type { AddressInfo } from "net";
import { RegisterApiDocs } from "../../../src/apiDocs/ApiDocs";

describe("API documentation page", () => {
  let server: Server;
  let base: string;

  beforeAll(async () => {
    const app = express();
    RegisterApiDocs(app, {
      config: {
        routes: { admin: "/admin", api: "/api" },
        serverURL: "https://backoffice.example.com/",
      },
      // The test's own login: the roles come in a header.
      authenticate: (req, _res, next) => {
        const roles = req.get("x-roles");
        if (roles !== undefined) {
          req.user = { id: "1", roles: roles.split(",") };
        }
        if (req.get("x-disabled-key")) {
          req.user._strategy = "api-key";
          req.user.enableAPIKey = false;
        }
        next();
      },
    } as any);
    server = app.listen(0, "127.0.0.1");
    await new Promise((resolve) => server.once("listening", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api-docs`;
  });

  afterAll(async () => {
    const closed = new Promise((resolve) => server.close(resolve));
    server.closeAllConnections();
    await closed;
  });

  const get = (path: string, headers: Record<string, string> = {}) =>
    fetch(`${base}${path}`, { headers });
  const paths = ["", "/init.js", "/swagger-ui.css", "/swagger-ui-bundle.js"];

  it.each(paths)("needs a login (%s)", async (path) => {
    const res = await get(path);
    expect(res.status).toBe(401);
    expect(await res.text()).toContain("/admin/login");
  });

  it.each(paths)("refuses other roles (%s)", async (path) => {
    const roles = "public,integration,mzinga-owner,custom";
    expect((await get(path, { "x-roles": roles })).status).toBe(403);
  });

  it("refuses an API key that isn't enabled", async () => {
    const res = await get("", { "x-roles": "admin", "x-disabled-key": "1" });
    expect(res.status).toBe(401);
  });

  it.each(["admin", "editor"])("is served to an %s", async (role) => {
    for (const path of [...paths, "/swagger-ui-standalone-preset.js"]) {
      const res = await get(path, { "x-roles": role });
      expect([path, res.status]).toEqual([path, 200]);
      expect(res.headers.get("cache-control")).toContain("private");
    }
  });

  it("offers the management API to admins only", async () => {
    const script = async (role: string) =>
      (await get("/init.js", { "x-roles": role })).text();
    expect(await script("editor")).toContain('"/api/openapi.json"');
    expect(await script("editor")).not.toContain("management");
    expect(await script("admin")).toContain(
      '"/api/management/v1/openapi.json"',
    );
  });

  it("loads nothing from other sites", async () => {
    const res = await get("", { "x-roles": "admin" });
    expect(res.headers.get("content-security-policy")).toContain(
      "connect-src 'self' https://backoffice.example.com;",
    );
    expect(await res.text()).not.toContain("http");
    expect(
      await (await get("/init.js", { "x-roles": "admin" })).text(),
    ).toContain('"validatorUrl":null');
  });

  it("doesn't serve the other files of the package", async () => {
    for (const path of [
      "/index.html",
      "/package.json",
      "/swagger-ui-bundle.js.map",
    ]) {
      expect((await get(path, { "x-roles": "admin" })).status).toBe(404);
    }
  });
});
