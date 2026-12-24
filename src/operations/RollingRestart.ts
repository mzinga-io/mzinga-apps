import fs from "fs";
import https from "https";

/**
 * Rolling restart of the tenant's Mzinga Deployments (decision AO2): the same
 * as `kubectl rollout restart`, it patches the pod template annotation
 * `kubectl.kubernetes.io/restartedAt`. Needs, from the Helm chart, the
 * Deployment names in MZINGA_RESTART_DEPLOYMENTS and a ServiceAccount allowed
 * to get and patch them.
 */
const SA_DIR = "/var/run/secrets/kubernetes.io/serviceaccount";

export type Env = { [key: string]: string | undefined };

export type Cluster = {
  host: string;
  port: string;
  namespace: string;
  token: string;
  ca?: Buffer;
};

export type RestartTarget = Cluster & { deployments: string[] };

export type RestartResult = {
  deployment: string;
  ok: boolean;
  status?: number;
  error?: string;
};

type FileSystem = Pick<typeof fs, "existsSync" | "readFileSync">;

export const RestartDeployments = (env: Env): string[] =>
  Array.from(
    new Set(
      (env.MZINGA_RESTART_DEPLOYMENTS || "")
        .split(",")
        .map((d) => d.trim())
        .filter((d) => /^[a-z0-9]([-a-z0-9]*[a-z0-9])?$/.test(d)),
    ),
  );

/** The Kubernetes API as this pod's ServiceAccount, or null outside Kubernetes. */
export const ResolveCluster = (
  env: Env = process.env,
  files: FileSystem = fs,
): Cluster | null => {
  const host = env.KUBERNETES_SERVICE_HOST;
  const tokenFile = `${SA_DIR}/token`;
  if (!host || !files.existsSync(tokenFile)) {
    return null;
  }
  const namespace =
    env.POD_NAMESPACE ||
    (files.existsSync(`${SA_DIR}/namespace`)
      ? String(files.readFileSync(`${SA_DIR}/namespace`)).trim()
      : "");
  if (!namespace) {
    return null;
  }
  return {
    host,
    port: env.KUBERNETES_SERVICE_PORT || "443",
    namespace,
    // Read on every call: the kubelet rotates projected tokens.
    token: String(files.readFileSync(tokenFile)).trim(),
    ca: files.existsSync(`${SA_DIR}/ca.crt`)
      ? (files.readFileSync(`${SA_DIR}/ca.crt`) as Buffer)
      : undefined,
  };
};

/** Where and what to restart, or null outside Kubernetes or without the chart settings. */
export const ResolveRestartTarget = (
  env: Env = process.env,
  files: FileSystem = fs,
): RestartTarget | null => {
  const deployments = RestartDeployments(env);
  const cluster = deployments.length ? ResolveCluster(env, files) : null;
  return cluster && { ...cluster, deployments };
};

export const RestartPatch = (now: Date) => ({
  spec: {
    template: {
      metadata: {
        annotations: { "kubectl.kubernetes.io/restartedAt": now.toISOString() },
      },
    },
  },
});

export type KubernetesResponse = { status: number; body: string };

export type PatchRequest = (
  target: RestartTarget,
  deployment: string,
  body: string,
) => Promise<KubernetesResponse>;

/** A strategic merge patch: only what is in `body` changes. */
export const KubernetesPatch = (
  target: Cluster,
  path: string,
  body: string,
): Promise<KubernetesResponse> =>
  new Promise((resolve, reject) => {
    const req = https.request(
      {
        host: target.host,
        port: target.port,
        method: "PATCH",
        path,
        headers: {
          Authorization: `Bearer ${target.token}`,
          "Content-Type": "application/strategic-merge-patch+json",
          Accept: "application/json",
          "Content-Length": Buffer.byteLength(body),
        },
        ca: target.ca,
        timeout: 10_000,
      },
      (res) => {
        let data = "";
        res.on("data", (chunk) => (data += chunk));
        res.on("end", () =>
          resolve({ status: res.statusCode || 0, body: data }),
        );
      },
    );
    req.on("timeout", () => req.destroy(new Error("Kubernetes API timeout")));
    req.on("error", reject);
    req.end(body);
  });

const httpsPatch: PatchRequest = (target, deployment, body) =>
  KubernetesPatch(
    target,
    `/apis/apps/v1/namespaces/${encodeURIComponent(target.namespace)}/deployments/${encodeURIComponent(deployment)}`,
    body,
  );

const reason = (body: string) => {
  try {
    return (
      (JSON.parse(body) as { message?: string }).message || body.slice(0, 200)
    );
  } catch {
    return body.slice(0, 200);
  }
};

/** Patches every Deployment; one failure doesn't stop the others. */
export const RollingRestart = async (
  target: RestartTarget,
  now: Date = new Date(),
  request: PatchRequest = httpsPatch,
): Promise<RestartResult[]> => {
  const body = JSON.stringify(RestartPatch(now));
  const results: RestartResult[] = [];
  for (const deployment of target.deployments) {
    try {
      const res = await request(target, deployment, body);
      results.push(
        res.status >= 200 && res.status < 300
          ? { deployment, ok: true, status: res.status }
          : {
              deployment,
              ok: false,
              status: res.status,
              error: reason(res.body),
            },
      );
    } catch (error) {
      results.push({ deployment, ok: false, error: (error as Error)?.message });
    }
  }
  return results;
};
