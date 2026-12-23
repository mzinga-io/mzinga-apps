import {
  Env,
  KubernetesPatch,
  KubernetesResponse,
  ResolveCluster,
  RestartPatch,
} from "../operations/RollingRestart";
import { SecretKey } from "./CredentialModel";

const NAME = /^[a-z0-9]([-a-z0-9.]*[a-z0-9])?$/;

/** Test seam: the environment, the token files and the Kubernetes call. */
export const CredentialStoreDeps: {
  env: () => Env;
  files?: Parameters<typeof ResolveCluster>[1];
  patch?: typeof KubernetesPatch;
} = { env: () => process.env };

const target = () => {
  const env = CredentialStoreDeps.env();
  const cluster = ResolveCluster(env, CredentialStoreDeps.files);
  const secret = env.MZINGA_KESTRA_CREDENTIALS_SECRET || "";
  const deployment = env.MZINGA_KESTRA_DEPLOYMENT || "";
  return cluster && NAME.test(secret) && NAME.test(deployment)
    ? { cluster, secret, deployment }
    : null;
};

/**
 * What Kestra's `secret()` needs: base64 in the environment variable, on top
 * of the base64 of the Secret itself.
 */
export const EncodeForKestra = (value: string): string =>
  Buffer.from(Buffer.from(value, "utf8").toString("base64")).toString("base64");

const assertOk = (what: string, { status }: KubernetesResponse) => {
  // The body isn't repeated: it could hold part of the request.
  if (status < 200 || status >= 300) {
    throw new Error(`${what}: Kubernetes answered ${status}`);
  }
};

/**
 * Pipeline credentials in the Kubernetes Secret that Kestra reads at startup,
 * so a change needs a rolling restart of Kestra (K7).
 */
export const CredentialStore = {
  IsAvailable: (): boolean => target() !== null,

  /** Values by name; null removes an entry. */
  async Apply(
    changes: Record<string, string | null>,
    now: Date = new Date(),
  ): Promise<void> {
    const entries = Object.entries(changes);
    if (!entries.length) {
      return;
    }
    const to = target();
    if (!to) {
      throw new Error("Kestra isn't installed by the Helm chart");
    }
    const patch = CredentialStoreDeps.patch || KubernetesPatch;
    const namespace = encodeURIComponent(to.cluster.namespace);
    assertOk(
      `Secret ${to.secret}`,
      await patch(
        to.cluster,
        `/api/v1/namespaces/${namespace}/secrets/${to.secret}`,
        JSON.stringify({
          data: Object.fromEntries(
            entries.map(([name, value]) => [
              SecretKey(name),
              value === null ? null : EncodeForKestra(value),
            ]),
          ),
        }),
      ),
    );
    assertOk(
      `Deployment ${to.deployment}`,
      await patch(
        to.cluster,
        `/apis/apps/v1/namespaces/${namespace}/deployments/${to.deployment}`,
        JSON.stringify(RestartPatch(now)),
      ),
    );
  },
};
