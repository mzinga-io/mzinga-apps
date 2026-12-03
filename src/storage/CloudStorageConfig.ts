import type { EnvConfig } from "../types";

// Server-only settings. None of these keys may start with PAYLOAD_PUBLIC_,
// otherwise build-env.js would copy them (and the credentials) into the admin bundle.

export type CloudStorageProvider = "s3" | "azure" | "gcs";

export type SignedURLSettings = {
  expiresIn: number;
  maxExpiresIn: number;
};

export type S3Settings = {
  bucket: string;
  region: string;
  endpoint?: string;
  forcePathStyle: boolean;
  credentials?: { accessKeyId: string; secretAccessKey: string };
};

export type AzureSettings = {
  containerName: string;
  baseURL: string;
  allowContainerCreate: boolean;
} & (
  | { auth: "key"; connectionString: string }
  /** DefaultAzureCredential: workload identity, managed identity, environment, CLI. */
  | { auth: "defaultCredential" }
);

export type GCSSettings = {
  bucket: string;
  projectId?: string;
  keyFilename?: string;
  credentials?: Record<string, unknown>;
  apiEndpoint?: string;
};

export type CloudStorageSettings =
  | { provider: "local" }
  | {
      provider: CloudStorageProvider;
      /** Upload collections to move to cloud storage. `undefined` means all of them. */
      collections?: string[];
      /** Root folder in the bucket or container. Each collection gets its own subfolder. */
      prefix: string;
      signedURLs: SignedURLSettings | false;
      s3?: S3Settings;
      azure?: AzureSettings;
      gcs?: GCSSettings;
    };

const PROVIDERS = ["local", "s3", "azure", "gcs"];
const DEFAULT_SIGNED_URL_EXPIRES_SECONDS = 900;
const DEFAULT_SIGNED_URL_MAX_EXPIRES_SECONDS = 3600;
// S3 and GCS signatures, and Azure user delegation keys, cap at 7 days.
const SIGNED_URL_HARD_LIMIT_SECONDS = 604800;

const fail = (message: string): never => {
  throw new Error(`Cloud storage configuration: ${message}`);
};

const value = (env: EnvConfig, key: string): string | undefined => {
  const v = env[key];
  return typeof v === "string" && v.trim() !== "" ? v.trim() : undefined;
};

const required = (env: EnvConfig, key: string, provider: string): string =>
  value(env, key) ??
  fail(`${key} is required when STORAGE_PROVIDER=${provider}.`);

const bool = (env: EnvConfig, key: string, defaultValue: boolean): boolean => {
  const v = value(env, key);
  if (v === undefined) return defaultValue;
  if (["true", "1"].includes(v.toLowerCase())) return true;
  if (["false", "0"].includes(v.toLowerCase())) return false;
  return fail(`${key} must be "true" or "false", got "${v}".`);
};

const seconds = (env: EnvConfig, key: string, defaultValue: number): number => {
  const v = value(env, key);
  if (v === undefined) return defaultValue;
  const n = /^\d+$/.test(v) ? Number(v) : NaN;
  if (!Number.isSafeInteger(n) || n < 1 || n > SIGNED_URL_HARD_LIMIT_SECONDS) {
    fail(
      `${key} must be a whole number of seconds between 1 and ${SIGNED_URL_HARD_LIMIT_SECONDS}, got "${v}".`,
    );
  }
  return n;
};

const trimSlashes = (s: string) => s.replace(/^\/+|\/+$/g, "");

const parseS3 = (env: EnvConfig): S3Settings => {
  const accessKeyId = value(env, "S3_ACCESS_KEY_ID");
  const secretAccessKey = value(env, "S3_SECRET_ACCESS_KEY");
  if (Boolean(accessKeyId) !== Boolean(secretAccessKey)) {
    fail(
      "set both S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY, or neither to use the default AWS credential chain (IAM role, IRSA, environment).",
    );
  }
  return {
    bucket: required(env, "S3_BUCKET", "s3"),
    region:
      value(env, "S3_REGION") ??
      value(env, "AWS_REGION") ??
      fail("S3_REGION (or AWS_REGION) is required when STORAGE_PROVIDER=s3."),
    endpoint: value(env, "S3_ENDPOINT"),
    forcePathStyle: bool(env, "S3_FORCE_PATH_STYLE", false),
    ...(accessKeyId ? { credentials: { accessKeyId, secretAccessKey } } : {}),
  };
};

const parseAzure = (env: EnvConfig): AzureSettings => {
  const containerName = required(env, "AZURE_STORAGE_CONTAINER_NAME", "azure");
  const connectionString = value(env, "AZURE_STORAGE_CONNECTION_STRING");
  const accountName = value(env, "AZURE_STORAGE_ACCOUNT_NAME");
  const accountKey = value(env, "AZURE_STORAGE_ACCOUNT_KEY");
  const accountURL = value(env, "AZURE_STORAGE_ACCOUNT_URL");
  const useDefaultCredential = bool(
    env,
    "AZURE_STORAGE_USE_DEFAULT_CREDENTIAL",
    false,
  );
  const allowContainerCreate = bool(
    env,
    "AZURE_STORAGE_ALLOW_CONTAINER_CREATE",
    false,
  );
  const trimURL = (u: string) => u.replace(/\/+$/, "");

  if (useDefaultCredential) {
    if (connectionString || accountKey) {
      fail(
        "AZURE_STORAGE_USE_DEFAULT_CREDENTIAL=true cannot be combined with AZURE_STORAGE_CONNECTION_STRING or AZURE_STORAGE_ACCOUNT_KEY.",
      );
    }
    const baseURL =
      accountURL ??
      (accountName
        ? `https://${accountName}.blob.core.windows.net`
        : fail(
            "set AZURE_STORAGE_ACCOUNT_NAME or AZURE_STORAGE_ACCOUNT_URL when AZURE_STORAGE_USE_DEFAULT_CREDENTIAL=true.",
          ));
    return {
      auth: "defaultCredential",
      containerName,
      baseURL: trimURL(baseURL),
      allowContainerCreate,
    };
  }

  let resolvedConnectionString: string;
  let baseURL: string;

  if (connectionString) {
    resolvedConnectionString = connectionString;
    const blobEndpoint = /(?:^|;)BlobEndpoint=([^;]+)/i.exec(
      connectionString,
    )?.[1];
    const name = /(?:^|;)AccountName=([^;]+)/i.exec(connectionString)?.[1];
    const suffix =
      /(?:^|;)EndpointSuffix=([^;]+)/i.exec(connectionString)?.[1] ??
      "core.windows.net";
    baseURL =
      accountURL ??
      blobEndpoint ??
      (name
        ? `https://${name}.blob.${suffix}`
        : fail(
            "could not read the account from AZURE_STORAGE_CONNECTION_STRING; set AZURE_STORAGE_ACCOUNT_URL.",
          ));
  } else if (accountName && accountKey) {
    baseURL = accountURL ?? `https://${accountName}.blob.core.windows.net`;
    const protocol = baseURL.startsWith("http:") ? "http" : "https";
    resolvedConnectionString = `DefaultEndpointsProtocol=${protocol};AccountName=${accountName};AccountKey=${accountKey};BlobEndpoint=${trimURL(baseURL)};`;
  } else {
    return fail(
      "set AZURE_STORAGE_CONNECTION_STRING, AZURE_STORAGE_ACCOUNT_NAME and AZURE_STORAGE_ACCOUNT_KEY, or AZURE_STORAGE_USE_DEFAULT_CREDENTIAL=true, when STORAGE_PROVIDER=azure.",
    );
  }

  return {
    auth: "key",
    containerName,
    connectionString: resolvedConnectionString,
    baseURL: trimURL(baseURL),
    allowContainerCreate,
  };
};

const parseGCS = (env: EnvConfig): GCSSettings => {
  const rawCredentials = value(env, "GCS_CREDENTIALS");
  let credentials: Record<string, unknown> | undefined;
  if (rawCredentials) {
    try {
      credentials = JSON.parse(rawCredentials);
    } catch {
      // Don't echo the value: it contains a private key.
      fail(
        "GCS_CREDENTIALS is not valid JSON (expected a service account key).",
      );
    }
  }
  return {
    bucket: required(env, "GCS_BUCKET", "gcs"),
    projectId: value(env, "GCS_PROJECT_ID"),
    keyFilename: value(env, "GCS_KEY_FILENAME"),
    credentials,
    apiEndpoint: value(env, "GCS_ENDPOINT"),
  };
};

export const CloudStorageConfig = {
  Parse(env: EnvConfig = {}): CloudStorageSettings {
    const provider = (value(env, "STORAGE_PROVIDER") ?? "local").toLowerCase();
    if (!PROVIDERS.includes(provider)) {
      fail(
        `STORAGE_PROVIDER must be one of ${PROVIDERS.join(", ")}, got "${provider}".`,
      );
    }
    if (provider === "local") {
      return { provider: "local" };
    }

    const collections = value(env, "STORAGE_COLLECTIONS")
      ?.split(",")
      .map((s) => s.trim())
      .filter(Boolean);

    const signedURLsEnabled = bool(env, "STORAGE_SIGNED_URLS_ENABLED", true);
    const maxExpiresIn = seconds(
      env,
      "STORAGE_SIGNED_URL_MAX_EXPIRES_SECONDS",
      DEFAULT_SIGNED_URL_MAX_EXPIRES_SECONDS,
    );
    const expiresIn = seconds(
      env,
      "STORAGE_SIGNED_URL_EXPIRES_SECONDS",
      Math.min(DEFAULT_SIGNED_URL_EXPIRES_SECONDS, maxExpiresIn),
    );
    if (expiresIn > maxExpiresIn) {
      fail(
        "STORAGE_SIGNED_URL_EXPIRES_SECONDS cannot be greater than STORAGE_SIGNED_URL_MAX_EXPIRES_SECONDS.",
      );
    }

    return {
      provider: provider as CloudStorageProvider,
      collections: collections?.length ? collections : undefined,
      // Defaults to TENANT, matching the per-tenant folder used by local storage.
      prefix: trimSlashes(
        value(env, "STORAGE_PREFIX") ?? value(env, "TENANT") ?? "",
      ),
      signedURLs: signedURLsEnabled ? { expiresIn, maxExpiresIn } : false,
      ...(provider === "s3" ? { s3: parseS3(env) } : {}),
      ...(provider === "azure" ? { azure: parseAzure(env) } : {}),
      ...(provider === "gcs" ? { gcs: parseGCS(env) } : {}),
    };
  },
  GetCollectionPrefix(rootPrefix: string, slug: string): string {
    return [trimSlashes(rootPrefix), slug].filter(Boolean).join("/");
  },
};
