import { describe, expect, it, jest } from "@jest/globals";
import { OpenApiDocument } from "../../../src/management/openapi";
import {
  CAPABILITIES,
  getRole,
  listRoles,
  RoleView,
  rolesEndpoints,
} from "../../../src/management/rolesEndpoints";

type Fn = (...args: unknown[]) => Promise<unknown>;

const fakeRes = () => {
  const res: any = {
    statusCode: 0,
    body: undefined,
    status(code: number) {
      res.statusCode = code;
      return res;
    },
    json(body: unknown) {
      res.body = body;
      return res;
    },
    set() {
      return res;
    },
  };
  return res;
};

const docs = [
  { id: "admin", label: "Admin", builtIn: true, adminPanel: false },
  { id: "auditor", label: "Auditor", auditRead: true, adminPanel: true },
];
const payload = {
  find: jest.fn<Fn>(async () => ({ docs })),
  findByID: jest.fn<Fn>(
    async (args: any) => docs.find((d) => d.id === args.id) || null,
  ),
};
const call = async (handler: any, req: Record<string, unknown> = {}) => {
  const res = fakeRes();
  await handler(
    {
      user: { id: "u1", roles: ["admin"] },
      payload,
      params: {},
      query: {},
      ...req,
    },
    res,
  );
  return res;
};

describe("management API: roles", () => {
  it("lists every role with all capabilities, built-in ones from the code", async () => {
    const res = await call(listRoles);
    expect(res.statusCode).toBe(200);
    expect(res.body.capabilities).toEqual(CAPABILITIES);
    const ids = res.body.docs.map((d: any) => d.id);
    expect(ids).toEqual([...ids].sort());
    expect(ids).toEqual(
      expect.arrayContaining([
        "admin",
        "auditor",
        "editor",
        "public",
        "integration",
        "mzinga-owner",
        "pipelines-admin",
      ]),
    );
    const admin = res.body.docs.find((d: any) => d.id === "admin");
    expect(admin).toMatchObject({
      builtIn: true,
      capabilities: {
        adminPanel: true,
        contentWrite: true,
        apiKeySelfService: false,
        auditRead: true,
        pipelines: true,
      },
    });
    const auditor = res.body.docs.find((d: any) => d.id === "auditor");
    expect(auditor).toEqual({
      id: "auditor",
      label: "Auditor",
      description: null,
      builtIn: false,
      capabilities: {
        adminPanel: true,
        contentWrite: false,
        apiKeySelfService: false,
        auditRead: true,
        pipelines: false,
      },
    });
  });

  it("returns one role, a built-in one not seeded yet, or 404", async () => {
    expect((await call(getRole, { params: { id: "auditor" } })).body.id).toBe(
      "auditor",
    );
    expect(
      (await call(getRole, { params: { id: "editor" } })).body,
    ).toMatchObject({
      builtIn: true,
      label: "Editor",
    });
    expect((await call(getRole, { params: { id: "nope" } })).statusCode).toBe(
      404,
    );
  });

  it("is for admins only", async () => {
    expect((await call(listRoles, { user: undefined })).statusCode).toBe(401);
    expect(
      (await call(listRoles, { user: { id: "u2", roles: ["editor"] } }))
        .statusCode,
    ).toBe(403);
  });

  it("registers read-only routes and documents them", () => {
    expect(rolesEndpoints.map((e) => `${e.method} ${e.path}`)).toEqual([
      "get /management/v1/roles",
      "get /management/v1/roles/:id",
    ]);
    const paths = OpenApiDocument().paths as Record<
      string,
      Record<string, unknown>
    >;
    expect(Object.keys(paths["/roles"])).toEqual(["get"]);
    expect(RoleView({ id: "x" }).capabilities.auditRead).toBe(false);
  });
});
