jest.mock("../../../src/utils/MZingaLogger", () => ({
  MZingaLogger: {
    Instance: {
      error: jest.fn(),
      debug: jest.fn(),
      info: jest.fn(),
      warn: jest.fn(),
    },
  },
}));
import { afterEach, describe, expect, it, jest } from "@jest/globals";
import { AUDIT_LOG_SLUG } from "../../../src/audit/AuditLog";
import {
  instancesEndpoints,
  restartInstances,
  RestartDeps,
} from "../../../src/management/instancesEndpoints";
import { OpenApiDocument } from "../../../src/management/openapi";
import {
  ResolveRestartTarget,
  RestartDeployments,
  RestartPatch,
  RollingRestart,
} from "../../../src/operations/RollingRestart";

type Fn = (...args: unknown[]) => Promise<unknown>;

const SA = "/var/run/secrets/kubernetes.io/serviceaccount";
const fakeFiles = (files: Record<string, string>) => ({
  existsSync: (p: any) =>
    Object.prototype.hasOwnProperty.call(files, String(p)),
  readFileSync: ((p: any) => Buffer.from(files[String(p)])) as any,
});
const inCluster = fakeFiles({
  [`${SA}/token`]: "token-1\n",
  [`${SA}/namespace`]: "tenant-a\n",
  [`${SA}/ca.crt`]: "CA",
});
const env = {
  KUBERNETES_SERVICE_HOST: "10.0.0.1",
  KUBERNETES_SERVICE_PORT: "443",
  MZINGA_RESTART_DEPLOYMENTS: "mzinga-api, mzinga-bo,mzinga-api,Bad_Name",
};

describe("rolling restart", () => {
  it("reads the Deployments, ignoring duplicates and invalid names", () => {
    expect(RestartDeployments(env)).toEqual(["mzinga-api", "mzinga-bo"]);
    expect(RestartDeployments({})).toEqual([]);
  });

  it("resolves the target only in Kubernetes with the chart settings", () => {
    expect(ResolveRestartTarget(env, inCluster)).toMatchObject({
      host: "10.0.0.1",
      namespace: "tenant-a",
      deployments: ["mzinga-api", "mzinga-bo"],
      token: "token-1",
    });
    expect(
      ResolveRestartTarget({ ...env, POD_NAMESPACE: "ns-b" }, inCluster)
        ?.namespace,
    ).toBe("ns-b");
    expect(
      ResolveRestartTarget(
        { ...env, MZINGA_RESTART_DEPLOYMENTS: "" },
        inCluster,
      ),
    ).toBeNull();
    expect(
      ResolveRestartTarget({ ...env, KUBERNETES_SERVICE_HOST: "" }, inCluster),
    ).toBeNull();
    expect(ResolveRestartTarget(env, fakeFiles({}))).toBeNull();
  });

  it("patches the restartedAt annotation of every Deployment, like kubectl rollout restart", async () => {
    const now = new Date("2026-12-15T08:00:00.000Z");
    const request = jest.fn<Fn>(async (_t, deployment) =>
      deployment === "mzinga-bo"
        ? {
            status: 403,
            body: JSON.stringify({ message: "forbidden: cannot patch" }),
          }
        : { status: 200, body: "{}" },
    );
    const target = ResolveRestartTarget(env, inCluster)!;
    const results = await RollingRestart(target, now, request as any);
    expect(results).toEqual([
      { deployment: "mzinga-api", ok: true, status: 200 },
      {
        deployment: "mzinga-bo",
        ok: false,
        status: 403,
        error: "forbidden: cannot patch",
      },
    ]);
    expect(JSON.parse(request.mock.calls[0][2] as string)).toEqual(
      RestartPatch(now),
    );
    expect(RestartPatch(now).spec.template.metadata.annotations).toEqual({
      "kubectl.kubernetes.io/restartedAt": "2026-12-15T08:00:00.000Z",
    });
  });

  it("keeps going when a call throws", async () => {
    const request = jest.fn<Fn>(async () => {
      throw new Error("timeout");
    });
    const results = await RollingRestart(
      ResolveRestartTarget(env, inCluster)!,
      new Date(),
      request as any,
    );
    expect(results.map((r) => r.error)).toEqual(["timeout", "timeout"]);
  });
});

describe("management API: POST /instances/restart", () => {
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
  const created: any[] = [];
  const payload = {
    collections: { [AUDIT_LOG_SLUG]: {} },
    create: jest.fn<Fn>(async (args: any) => {
      created.push(args);
      return args.data;
    }),
  };
  const call = async (
    user: unknown = { id: "u1", collection: "users", roles: ["admin"] },
  ) => {
    const res = fakeRes();
    await restartInstances({ user, payload, context: {} } as any, res);
    return res;
  };
  afterEach(() => {
    RestartDeps.env = () => process.env;
    RestartDeps.files = undefined;
    RestartDeps.request = undefined;
    created.length = 0;
  });

  it("answers 202 with an operation ID and records the restart", async () => {
    RestartDeps.env = () => env;
    RestartDeps.files = inCluster;
    RestartDeps.request = (async () => ({ status: 200, body: "{}" })) as any;
    const res = await call();
    expect(res.statusCode).toBe(202);
    expect(res.body.operationId).toMatch(/^[0-9a-f-]{36}$/);
    expect(res.body.deployments.map((d: any) => d.deployment)).toEqual([
      "mzinga-api",
      "mzinga-bo",
    ]);
    expect(created[0].data).toMatchObject({
      action: "restart-instance",
      outcome: "success",
      details: {
        mode: "rolling",
        via: "management-api",
        namespace: "tenant-a",
      },
    });
  });

  it("answers 502 and records a failure when a Deployment can't be patched", async () => {
    RestartDeps.env = () => env;
    RestartDeps.files = inCluster;
    RestartDeps.request = (async () => ({ status: 403, body: "{}" })) as any;
    const res = await call();
    expect(res.statusCode).toBe(502);
    expect(created[0].data.outcome).toBe("failure");
  });

  it("answers 501 outside Kubernetes", async () => {
    RestartDeps.env = () => ({});
    RestartDeps.files = fakeFiles({});
    expect((await call()).statusCode).toBe(501);
    expect(created).toHaveLength(0);
  });

  it("is for admins only", async () => {
    expect((await call(null)).statusCode).toBe(401);
    expect((await call({ id: "u2", roles: ["editor"] })).statusCode).toBe(403);
  });

  it("is registered and documented", () => {
    expect(instancesEndpoints.map((e) => `${e.method} ${e.path}`)).toEqual([
      "get /management/v1/instances",
      "post /management/v1/instances/restart",
    ]);
    const paths = OpenApiDocument().paths as Record<
      string,
      Record<string, unknown>
    >;
    expect(Object.keys(paths["/instances/restart"])).toEqual(["post"]);
    expect(Object.keys(paths["/instances"])).toEqual(["get"]);
  });
});
