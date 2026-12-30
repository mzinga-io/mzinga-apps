import type { PipelineLake } from "./PipelineModel";
import { Dialect, HasCatalogs, SqlProblem } from "./Sql";
import { ConnectorUrl } from "./connectors";
import { SystemsOf } from "./setup/ManualSystems";
import {
  FindKestraExpressions,
  Problem,
  ValidateHeaderNameSyntax,
} from "./PipelineModel";

/**
 * Credentials that pipelines refer to by name (K7, K27). The secret values
 * are only in the Kubernetes Secret that Kestra reads, never in the database.
 * No Mzinga imports: also used by the admin bundle and the flow generator.
 */
export const PIPELINE_CREDENTIALS_SLUG = "pipeline-credentials";

export const HTTP_CREDENTIAL_TYPES = [
  "basic",
  "bearer",
  "api-key",
  "headers",
  "oauth2",
  "login",
] as const;
export const CREDENTIAL_TYPES = [
  ...HTTP_CREDENTIAL_TYPES,
  "amqp",
  "kafka",
  "smtp",
  "ai",
  "aws",
  "google",
  "azure-storage",
  "alibaba",
  "deepl",
  "databricks",
  "fabric",
  "trino",
] as const;
export type CredentialType = (typeof CREDENTIAL_TYPES)[number];

export const IsHttpCredential = (type: unknown): boolean =>
  (HTTP_CREDENTIAL_TYPES as readonly unknown[]).includes(type);

/** The data lake that comes with each cloud, or that the credential is for. */
export const LAKE_DIALECTS: Record<string, Dialect> = {
  aws: "athena",
  google: "bigquery",
  alibaba: "maxcompute",
  databricks: "databricks",
  fabric: "fabric",
  trino: "trino",
};

/** Whether a credential of this type can be used there. */
export const FitsUse = (type: unknown, kind: unknown): boolean =>
  kind === "http"
    ? IsHttpCredential(type)
    : kind === "ai"
      ? ["ai", "aws", "google"].includes(type as string)
      : kind === "storage"
        ? ["aws", "google", "azure-storage", "alibaba"].includes(type as string)
        : kind === "lake"
          ? Object.keys(LAKE_DIALECTS).includes(type as string)
          : kind === "translate"
            ? type === "deepl" || FitsUse(type, "ai")
            : type === kind;

/** The secret of each type; `optional` ones may be left out. */
const SECRET_FIELDS: Record<
  CredentialType,
  { name: string; optional?: boolean }[]
> = {
  basic: [{ name: "password" }],
  bearer: [{ name: "token" }],
  "api-key": [{ name: "apiKey" }],
  headers: [],
  oauth2: [{ name: "clientSecret" }],
  login: [],
  amqp: [{ name: "password" }],
  kafka: [{ name: "password", optional: true }],
  smtp: [{ name: "password", optional: true }],
  ai: [{ name: "apiKey", optional: true }],
  aws: [{ name: "secretAccessKey" }],
  google: [{ name: "serviceAccount" }],
  "azure-storage": [{ name: "storageKey" }],
  alibaba: [{ name: "secretAccessKey" }],
  deepl: [{ name: "apiKey" }],
  databricks: [{ name: "token" }],
  fabric: [{ name: "clientSecret" }],
  trino: [{ name: "password", optional: true }],
};

/** Types whose secrets are a list of names with a value each. */
const SECRET_LISTS: Partial<Record<CredentialType, string>> = {
  headers: "secretHeaders",
  login: "loginFields",
};

export const ALL_SECRET_FIELDS = [
  "password",
  "token",
  "apiKey",
  "clientSecret",
  "secretAccessKey",
  "serviceAccount",
  "storageKey",
];
export const ALL_SECRET_LISTS = ["secretHeaders", "loginFields"];

const LAKE_FIELDS = ["datasets", "lakeAccess"];

/** The other fields of each type; the rest is emptied on save. */
const PLAIN_FIELDS: Record<CredentialType, string[]> = {
  basic: ["hosts", "username"],
  bearer: ["hosts"],
  "api-key": ["hosts", "sendIn", "sendName", "sendPrefix"],
  headers: ["hosts"],
  oauth2: [
    "hosts",
    "tokenUrl",
    "clientId",
    "scope",
    "audience",
    "clientAuthentication",
  ],
  login: [
    "hosts",
    "loginUrl",
    "loginFormat",
    "tokenIn",
    "tokenPath",
    "sendIn",
    "sendName",
    "sendPrefix",
  ],
  amqp: ["host", "port", "virtualHost", "username", "tls"],
  kafka: ["bootstrapServers", "securityProtocol", "saslMechanism", "username"],
  smtp: ["host", "port", "transportStrategy", "username", "from"],
  ai: ["provider", "address", "models"],
  aws: [
    "accessKeyId",
    "region",
    "storageAddress",
    "buckets",
    "models",
    ...LAKE_FIELDS,
    "queryResults",
  ],
  google: [
    "projectId",
    "clientEmail",
    "region",
    "buckets",
    "models",
    ...LAKE_FIELDS,
    "queryGigabytes",
  ],
  "azure-storage": ["accountName", "storageAccess", "buckets"],
  alibaba: ["accessKeyId", "region", "buckets", ...LAKE_FIELDS],
  deepl: ["deeplPlan"],
  databricks: ["host", "httpPath", ...LAKE_FIELDS],
  fabric: [
    "tenantId",
    "clientId",
    "sqlEndpointId",
    "warehouseId",
    ...LAKE_FIELDS,
  ],
  trino: ["host", "port", "tls", "username", ...LAKE_FIELDS],
};

export const UsesField = (type: unknown, field: string): boolean =>
  Boolean(PLAIN_FIELDS[type as CredentialType]?.includes(field));

/** What to enter for a type, without and with the secrets. */
export const FieldsOfType = (type: CredentialType) => ({
  // Both are read from the key file.
  settings: [
    ...PLAIN_FIELDS[type].filter(
      (field) => !["projectId", "clientEmail"].includes(field),
    ),
    ...(UsesField(type, "hosts") ? ["systemAddress"] : []),
  ],
  secrets: SECRET_FIELDS[type],
  secretList: SECRET_LISTS[type],
});

/** Leaves nothing behind that the type doesn't use. */
export const CleanCredential = (
  data: Record<string, any>,
  type: CredentialType,
): Record<string, any> => {
  const cleaned = { ...data };
  for (const field of new Set(Object.values(PLAIN_FIELDS).flat())) {
    if (!UsesField(type, field)) {
      cleaned[field] = [
        "hosts",
        "bootstrapServers",
        "models",
        "buckets",
        "datasets",
      ].includes(field)
        ? []
        : null;
    }
  }
  return cleaned;
};

/** Where the secrets go, and how protected they are on the way. */
const DESTINATION_FIELDS = [
  "provider",
  "address",
  "tokenUrl",
  "loginUrl",
  "host",
  "port",
  "tls",
  "securityProtocol",
  "saslMechanism",
  "transportStrategy",
  "storageAddress",
  // Part of the name of the server.
  "accountName",
  "storageAccess",
  "deeplPlan",
  "tenantId",
  "sqlEndpointId",
];
const DESTINATION_LISTS = ["hosts", "bootstrapServers"];

/** Fields that would send the stored secrets somewhere new. */
export const ChangedDestinations = (
  data: Record<string, any>,
  existing: CredentialDoc,
): string[] => [
  ...DESTINATION_FIELDS.filter(
    (field) =>
      UsesField(existing.type, field) &&
      data[field] !== undefined &&
      (data[field] ?? null) !== (existing[field] ?? null),
  ),
  // Removing a server is fine.
  ...DESTINATION_LISTS.filter(
    (field) =>
      UsesField(existing.type, field) &&
      Array.isArray(data[field]) &&
      data[field].some(
        (server: string) =>
          !((existing[field] as string[]) || []).includes(server),
      ),
  ),
];

const MAX_SECRET_LENGTH = 8192;
const SEND_AGAIN =
  "Enter it again: the credential would now be sent somewhere else.";

type ListRow = { id?: string; name?: string; value?: string | null };

export type CredentialDoc = {
  id?: string;
  name: string;
  type: CredentialType;
  owner?: unknown;
  hosts?: string[] | null;
  secretHeaders?: ListRow[] | null;
  loginFields?: ListRow[] | null;
  /** Which secrets have a value: `password`, `loginFields.username`. */
  storedSecrets?: string[] | null;
  /** Which required secrets nobody has entered yet, named the same way. */
  missingSecrets?: string[] | null;
  /** A work tool without its own address uses it. */
  systemAddress?: string | null;
  /** Of the guided setup, see SetupGuides. */
  guide?: string | null;
  /** Chosen in the form, see ManualSystems. */
  system?: string | null;
  [field: string]: unknown;
};

/**
 * The name in the Secret, read by Kestra as `secret('PASSWORD_CRM')`. The kind
 * comes first and holds no underscore, and names of list entries are in hex,
 * so two credentials never share a key.
 */
export const SecretName = (
  credential: string,
  field: string,
  entry?: string,
): string => {
  const parts = [field, credential.replace(/-/g, "_")];
  if (entry !== undefined) {
    parts.push(
      Array.from(new TextEncoder().encode(entry))
        .map((byte) => byte.toString(16).padStart(2, "0"))
        .join(""),
    );
  }
  return parts.join("_").toUpperCase();
};

export const SecretKey = (name: string): string => `SECRET_${name}`;

/**
 * The key file of a Google service account, made again from the parts that are
 * needed. Used as it came, it could send the sign-in to another server
 * (`token_uri`), or make Kestra read a file or start a program (other types).
 */
export const ReadServiceAccount = (
  value: string,
): { secret: string; projectId: string; clientEmail: string } | string => {
  let file: any;
  try {
    file = JSON.parse(value);
  } catch {
    return "Paste the whole key file of the service account (JSON).";
  }
  const { type, project_id, client_email, private_key } = file || {};
  if (type !== "service_account") {
    return 'Only the key file of a service account works ("type": "service_account").';
  }
  if (
    !/^[a-z][a-z0-9.:-]{3,60}$/.test(String(project_id)) ||
    !/^[a-z0-9.@-]{5,200}\.gserviceaccount\.com$/.test(String(client_email)) ||
    !/^-----BEGIN PRIVATE KEY-----\n[A-Za-z0-9+/=\n]+-----END PRIVATE KEY-----\n?$/.test(
      String(private_key),
    )
  ) {
    return "The key file isn't complete.";
  }
  const optional = (name: string) =>
    /^[A-Za-z0-9]{1,100}$/.test(String(file[name] ?? ""))
      ? { [name]: file[name] }
      : {};
  return {
    projectId: project_id,
    clientEmail: client_email,
    secret: JSON.stringify({
      type,
      project_id,
      ...optional("private_key_id"),
      private_key,
      client_email,
      ...optional("client_id"),
      token_uri: "https://oauth2.googleapis.com/token",
    }),
  };
};

/** Saved without a secret that it needs (MCP6): no pipeline can run with it. */
export const IsWaitingForSecret = (
  credential: Pick<CredentialDoc, "missingSecrets"> | null | undefined,
): boolean => Boolean(credential?.missingSecrets?.length);

/** `password`, or `loginFields.username` for an entry of a list. */
const secretNameOf = (credential: string, stored: string): string => {
  const dot = stored.indexOf(".");
  return dot < 0
    ? SecretName(credential, stored)
    : SecretName(credential, stored.slice(0, dot), stored.slice(dot + 1));
};

/** Every key the credential has in the Secret. */
export const SecretNamesOf = (doc: CredentialDoc): string[] =>
  (doc.storedSecrets || []).map((stored) => secretNameOf(doc.name, stored));

const checkSecret = (field: string, value: unknown): Problem[] => {
  if (typeof value !== "string") {
    return [{ field, message: "The value must be a text." }];
  }
  if (value.length > MAX_SECRET_LENGTH) {
    return [{ field, message: `Use at most ${MAX_SECRET_LENGTH} characters.` }];
  }
  if (/[\r\n\0]/.test(value)) {
    return [{ field, message: "No line breaks." }];
  }
  // Kestra would evaluate it.
  return FindKestraExpressions(value, field);
};

/** Kafka with a user name and password. */
export const NeedsSasl = (credential: Record<string, any>): boolean =>
  credential.type === "kafka" &&
  String(credential.securityProtocol ?? "SASL_SSL").startsWith("SASL");

/** With its own address, a provider may do without a key. */
const needsKey = (credential: Record<string, any>): boolean =>
  credential.type === "ai" &&
  !["ollama", "compatible"].includes(credential.provider);

export type TakenSecrets = {
  /** The document without any secret value. */
  data: Record<string, any>;
  /** Changes to the Secret: a value, or null to remove the entry. */
  changes: Record<string, string | null>;
  problems: Problem[];
};

/**
 * Takes the secret values out of what the caller sent. A new credential needs
 * all of them, unless `secretLater` says that someone enters them later; a
 * credential that is complete can't go back to that. Later, the ones left out stay as they are, unless the
 * credential would be sent somewhere else: whoever may change it could
 * otherwise read them on a server of their own.
 */
export const TakeSecrets = (
  input: Record<string, any>,
  existing?: CredentialDoc,
): TakenSecrets => {
  const data = { ...input };
  const changes: TakenSecrets["changes"] = {};
  const problems: Problem[] = [];
  const type = (existing?.type ?? data.type) as CredentialType;
  const name = String(existing?.name ?? data.name ?? "");
  const before = new Set(existing?.storedSecrets || []);
  const after = new Set<string>();
  const sendAgain =
    existing !== undefined && ChangedDestinations(data, existing).length > 0;
  const missing: string[] = [];
  const mayWait =
    (data.secretLater ?? existing?.secretLater) === true &&
    (!existing || IsWaitingForSecret(existing));

  const take = (
    key: string,
    field: string,
    value: unknown,
    optional = false,
  ) => {
    if (value !== undefined && value !== null && value !== "") {
      problems.push(...checkSecret(field, value));
      changes[secretNameOf(name, key)] = value as string;
      after.add(key);
    } else if (before.has(key) && !(optional && value === null)) {
      after.add(key);
      if (sendAgain) {
        problems.push({ field, message: SEND_AGAIN });
      }
    } else if (!optional && mayWait) {
      missing.push(key);
    } else if (!optional) {
      problems.push({ field, message: "This field is required." });
    }
  };

  const wanted = SECRET_FIELDS[type] || [];
  if (type === "google") {
    // Both are read from the key.
    delete data.projectId;
    delete data.clientEmail;
    const read =
      typeof data.serviceAccount === "string" && data.serviceAccount
        ? ReadServiceAccount(data.serviceAccount)
        : undefined;
    if (typeof read === "string") {
      problems.push({ field: "serviceAccount", message: read });
      delete data.serviceAccount;
      return { data, changes, problems };
    }
    if (read) {
      data.serviceAccount = read.secret;
      data.projectId = read.projectId;
      data.clientEmail = read.clientEmail;
    }
  }
  for (const field of ALL_SECRET_FIELDS) {
    const value = data[field];
    delete data[field];
    const definition = wanted.find((f) => f.name === field);
    if (definition) {
      const optional =
        definition.optional &&
        !NeedsSasl({ ...existing, ...data }) &&
        !needsKey({ ...existing, ...data });
      take(field, field, value, optional);
    }
  }
  for (const list of ALL_SECRET_LISTS) {
    if (SECRET_LISTS[type] !== list) {
      data[list] = [];
      continue;
    }
    // Not sent: the entries stay.
    const sent =
      data[list] === undefined && existing ? existing[list] : data[list];
    const rows = (Array.isArray(sent) ? sent : []) as ListRow[];
    if (!rows.length) {
      problems.push({ field: list, message: "Add at least one entry." });
    }
    const seen = new Set<string>();
    data[list] = rows.map((sentRow, index) => {
      const { value, ...row } = sentRow || {};
      const field = `${list}.${index}`;
      const entry = String(row.name ?? "");
      // Header names don't depend on upper and lower case.
      const same = list === "secretHeaders" ? entry.toLowerCase() : entry;
      if (seen.has(same)) {
        problems.push({
          field: `${field}.name`,
          message: `"${entry}" is there twice.`,
        });
      }
      seen.add(same);
      take(`${list}.${entry}`, `${field}.value`, value);
      return row;
    });
  }
  before.forEach((key) => {
    if (!after.has(key)) {
      changes[secretNameOf(name, key)] = null;
    }
  });
  data.storedSecrets = [...after].sort();
  data.missingSecrets = missing.sort();
  data.secretLater = missing.length > 0;
  return { data, changes, problems };
};

/** `api.example.com`, or `*.example.com` for every name below it. */
const HOST_PATTERN =
  /^(\*\.)?[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*(:\d{1,5})?$/;

export const ValidateHosts = (value: unknown): true | string => {
  const hosts = Array.isArray(value) ? value : [];
  if (!hosts.length) {
    return "Name the servers this credential may be sent to.";
  }
  const invalid = hosts.filter(
    (h) =>
      typeof h !== "string" ||
      !HOST_PATTERN.test(h) ||
      // "*.com" would allow almost everything.
      (h.startsWith("*.") && h.split(".").length < 3),
  );
  return invalid.length
    ? `Not a server name: ${invalid.join(", ")}. Use api.example.com or *.example.com, in lower case.`
    : true;
};

/** Whether a credential may be sent to this URL. */
export const IsHostAllowed = (
  url: string,
  hosts: string[] | null | undefined,
): boolean => {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  const { hostname, host } = parsed;
  return (hosts || []).some((pattern) => {
    // Without a port in the pattern, any port.
    const actual = /:\d+$/.test(pattern) ? host : hostname;
    return pattern.startsWith("*.")
      ? actual.endsWith(pattern.slice(1))
      : actual === pattern;
  });
};

/** `broker.example.com`, without scheme or port. */
export const ValidateServer = (value: unknown): true | string =>
  typeof value === "string" &&
  /^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$/.test(value)
    ? true
    : "Use the name of the server, without https:// and without the port.";

export const ValidateBootstrapServers = (value: unknown): true | string => {
  const servers = Array.isArray(value) ? value : [];
  return servers.length &&
    servers.every(
      (s) =>
        typeof s === "string" &&
        /^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?:\d{1,5}$/.test(s),
    )
    ? true
    : "Name at least one server with its port, e.g. kafka.example.com:9093.";
};

/** The header or query parameter that carries the key or token. */
export const ValidateSendName = (
  value: unknown,
  sendIn: unknown,
): true | string =>
  sendIn === "query"
    ? typeof value === "string" && /^[A-Za-z0-9_.~-]{1,100}$/.test(value)
      ? true
      : "Use letters, digits and _ . ~ - for a query parameter."
    : ValidateHeaderNameSyntax(value);

/** Where the token is in the answer to the login: `token`, `data.accessToken`, or a header. */
export const ValidateTokenPath = (
  value: unknown,
  tokenIn: unknown,
): true | string =>
  tokenIn === "header"
    ? ValidateHeaderNameSyntax(value)
    : typeof value === "string" &&
        /^[A-Za-z_][A-Za-z0-9_-]*(\.[A-Za-z_][A-Za-z0-9_-]*){0,9}$/.test(value)
      ? true
      : "Use names separated by dots, e.g. token or data.accessToken.";

/** AI providers, and the server each one uses without an address of its own. */
export const AI_PROVIDERS = {
  openai: "api.openai.com",
  "azure-openai": null,
  gemini: "generativelanguage.googleapis.com",
  anthropic: "api.anthropic.com",
  mistral: "api.mistral.ai",
  ollama: null,
  compatible: null,
} as const;
export type AiProvider = keyof typeof AI_PROVIDERS;

/** Azure, Ollama and compatible servers have an address; the others are fixed. */
export const HasAiAddress = (provider: unknown): boolean =>
  AI_PROVIDERS[provider as AiProvider] === null;

const AZURE_AI =
  /^https:\/\/[a-z0-9-]+\.(openai\.azure\.com|cognitiveservices\.azure\.com|services\.ai\.azure\.com)(\/|$)/;

export const ValidateAiAddress = (
  value: unknown,
  provider: unknown,
): true | string =>
  provider === "azure-openai" && !AZURE_AI.test(String(value ?? ""))
    ? "Use the endpoint of the Azure resource, e.g. https://example.openai.azure.com."
    : true;

/**
 * Kestra's block on internal addresses doesn't cover AI calls, and a name can
 * point to an internal one: only an admin chooses a server freely.
 */
export const NeedsAdminForAddress = (
  data: Record<string, any>,
  existing?: CredentialDoc,
): boolean => {
  const provider = data.provider ?? existing?.provider;
  return (
    (existing?.type ?? data.type) === "ai" &&
    HasAiAddress(provider) &&
    provider !== "azure-openai" &&
    (!existing || ChangedDestinations(data, existing).length > 0)
  );
};

/** The part of a name or address that never leaves the cluster or the network. */
export const IsInternalServer = (server: string): boolean => {
  const name = server.toLowerCase().replace(/:\d+$/, "");
  const labels = name.split(".");
  if (/^(\d+|0x[0-9a-f]*)$/.test(labels[labels.length - 1])) {
    // An address. Short and hexadecimal forms are only used to hide one.
    const [a, b] = labels.map(Number);
    return (
      !/^(0|[1-9]\d{0,2})(\.(0|[1-9]\d{0,2})){3}$/.test(name) ||
      [0, 10, 127].includes(a) ||
      a >= 224 ||
      (a === 100 && b >= 64 && b < 128) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b < 32) ||
      (a === 192 && b === 168)
    );
  }
  return (
    labels.length === 1 ||
    ["local", "localhost", "internal", "svc"].includes(
      labels[labels.length - 1],
    )
  );
};

/**
 * Fields with an internal server that wasn't there before. Kestra's block on
 * internal addresses covers HTTP only, not brokers and mail servers.
 */
export const NewInternalServers = (
  data: Record<string, any>,
  existing?: CredentialDoc,
): string[] => {
  const type = existing?.type ?? data.type;
  return ["host", "bootstrapServers"].filter(
    (field) =>
      UsesField(type, field) &&
      (!existing || ChangedDestinations(data, existing).includes(field)) &&
      [data[field]]
        .flat()
        .some(
          (server) => typeof server === "string" && IsInternalServer(server),
        ),
  );
};

/** Whether a server for S3 was chosen that wasn't there before. */
export const NeedsAdminForStorage = (
  data: Record<string, any>,
  existing?: CredentialDoc,
): boolean =>
  (existing?.type ?? data.type) === "aws" &&
  Boolean(data.storageAddress) &&
  data.storageAddress !== existing?.storageAddress;

/** `eu-west-1`; it becomes part of a server's name. */
export const ValidateRegion = (value: unknown): true | string =>
  typeof value === "string" && /^[a-z]{2,20}(-[a-z0-9]{1,20}){0,4}$/.test(value)
    ? true
    : "Use the short name of the region, e.g. eu-west-1.";

const BUCKET = /^[a-z0-9][a-z0-9._-]{1,220}[a-z0-9]$/;
export const ValidateBucket = (value: unknown): true | string =>
  typeof value === "string" && BUCKET.test(value) && !value.includes("..")
    ? true
    : "Use the name of a bucket or container: small letters, digits and . _ -";

export const ValidateBuckets = (
  value: unknown,
  { type, models, datasets }: Record<string, any> = {},
): true | string => {
  const list = Array.isArray(value) ? value : [];
  if (!list.length) {
    return datasets?.length ||
      (["aws", "google"].includes(type) && models?.length)
      ? true
      : ["aws", "google"].includes(type)
        ? "Name the buckets, models or datasets that pipelines may use."
        : type === "alibaba"
          ? "Name the buckets or projects that pipelines may use."
          : "Name the buckets or containers that pipelines may use.";
  }
  return list.length <= 50 && list.every((b) => ValidateBucket(b) === true)
    ? true
    : "Name 1 to 50 buckets or containers: small letters, digits and . _ -";
};

export const ValidateAiModels = (value: unknown): true | string => {
  const list = Array.isArray(value) ? value : [];
  return list.length > 0 &&
    list.length <= 50 &&
    list.every((m) => /^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,199}$/.test(String(m)))
    ? true
    : "Name 1 to 50 models as the provider writes them, e.g. gemini-3.5-flash.";
};

/** DeepL has a server for each kind of account; a key works on one of them. */
export const DEEPL_SERVERS = {
  free: "api-free.deepl.com",
  pro: "api.deepl.com",
} as const;
export type DeeplPlan = keyof typeof DEEPL_SERVERS;

/** What each part of a pipeline can sign in with. */
export type CredentialUse = {
  field: string;
  name: string;
  kind:
    | "http"
    | "amqp"
    | "kafka"
    | "smtp"
    | "ai"
    | "storage"
    | "lake"
    | "translate";
  url?: string;
  /** Of an AI step. */
  model?: string | null;
  /** Of a cloud storage step. */
  bucket?: string | null;
  /** Of a data lake step. */
  lake?: Pick<PipelineLake, "task" | "database" | "sql" | "source" | "replace">;
};

const USED_AS: Record<string, CredentialUse["kind"]> = {
  connector: "http",
  email: "smtp",
};

type MaybeUse = Omit<CredentialUse, "name"> & { name?: string | null };

/** Of steps or publications, the steps of a "for each" included. */
const usesOf = (path: string, blocks: any): MaybeUse[] =>
  (Array.isArray(blocks) ? blocks : []).flatMap((block: any, index) => [
    {
      field: `${path}.${index}.credential`,
      name: block?.credential,
      kind: USED_AS[block?.blockType] || block?.blockType,
      url: block?.blockType === "connector" ? ConnectorUrl(block) : block?.url,
      ...(["ai", "translate"].includes(block?.blockType)
        ? { model: block.model }
        : {}),
      ...(block?.blockType === "storage" ? { bucket: block.bucket } : {}),
      ...(block?.blockType === "lake" ? { lake: block } : {}),
    },
    ...usesOf(`${path}.${index}.steps`, block?.steps),
  ]);

export const CredentialUses = (pipeline: any): CredentialUse[] => {
  const uses: MaybeUse[] = [
    {
      field: "trigger.credential",
      name: pipeline?.trigger?.credential,
      kind: pipeline?.trigger?.type,
    },
    ...usesOf("steps", pipeline?.steps),
    ...usesOf("publications", pipeline?.publications),
    {
      field: "onError.credential",
      name: pipeline?.onError?.credential,
      kind: "smtp",
    },
  ];
  return uses.filter((use): use is CredentialUse => Boolean(use.name));
};

/**
 * Where a work tool sends to: its own address, else the one of its credential
 * when that is for this system, else the usual one of the system.
 */
export const AddressOf = (
  step: { system?: unknown; url?: unknown },
  credential?: Pick<CredentialDoc, "systemAddress" | "guide" | "system">,
): string => {
  const systems = credential && SystemsOf(credential);
  const isForSystem = !systems || systems.includes(String(step?.system));
  return String(
    step?.url ||
      (isForSystem && credential?.systemAddress) ||
      ConnectorUrl(step),
  );
};

/** Work tools without an address get the one of their credential. */
export const WithSystemAddresses = <T>(
  pipeline: T,
  credentials: Map<string, CredentialDoc>,
): T => {
  const fill = (blocks: any): any =>
    Array.isArray(blocks)
      ? blocks.map((block) => ({
          ...block,
          ...(block?.steps ? { steps: fill(block.steps) } : {}),
          ...(block?.blockType === "connector" && !block.url
            ? { url: AddressOf(block, credentials.get(block.credential)) }
            : {}),
        }))
      : blocks;
  const { steps, publications } = pipeline as any;
  return {
    ...pipeline,
    ...(steps ? { steps: fill(steps) } : {}),
    ...(publications ? { publications: fill(publications) } : {}),
  };
};

/** Made by the guided setup, and nobody has done the steps yet. */
export const IsNotConnected = (credential: CredentialDoc): boolean =>
  IsWaitingForSecret(credential) && !credential.hosts?.length;

/**
 * Regular expression (JSONata) for the servers that a request may call with a
 * full address: the one in its URL, and those of its credential.
 */
export const AllowedServers = (
  url: string,
  hosts: string[] | null | undefined,
): string => {
  const { protocol, host } = new URL(url);
  const escape = (value: string) => value.replace(/[^a-z0-9:-]/gi, "\\$&");
  const patterns = (hosts || []).map(
    (pattern) =>
      (pattern.startsWith("*.")
        ? `[a-z0-9.-]+${escape(pattern.slice(1))}`
        : escape(pattern)) + (/:\d+$/.test(pattern) ? "" : "(:[0-9]+)?"),
  );
  return `/^${protocol}\\/\\/(${[escape(host), ...patterns].join("|")})([\\/?]|$)/i`;
};

/** Why a data lake step may not do this with the credential, or null. */
const lakeMismatch = (
  { name, lake }: CredentialUse,
  credential: CredentialDoc,
): string | null => {
  const dialect = LAKE_DIALECTS[credential.type];
  const scopes = (credential.datasets as string[]) || [];
  const project = credential.projectId as string | undefined;
  const mayChange = credential.lakeAccess === "change";
  const { task, database, sql, source, replace } = lake!;
  if (!scopes.length) {
    return `"${name}" has no datasets, databases or projects: name the ones that pipelines may use.`;
  }
  if (dialect === "athena" && !credential.queryResults) {
    return `"${name}" has no place for the results of Athena.`;
  }
  if (HasCatalogs(dialect) !== database?.includes(".")) {
    return HasCatalogs(dialect)
      ? "Write the catalog and the schema, e.g. main.sales."
      : `Write only the name, without a dot: ${database}.`;
  }
  const own = [database, `${project}.${database}`];
  if (!scopes.some((scope) => own.includes(scope))) {
    return `"${name}" doesn't allow ${database}.`;
  }
  if (task === "load") {
    if (!mayChange) {
      return `"${name}" is only for reading.`;
    }
    return dialect !== "bigquery" && (source === "file" || replace)
      ? "Only BigQuery loads files and replaces the rows that are there."
      : null;
  }
  return SqlProblem(sql, dialect, {
    scopes,
    mayChange,
    project: HasCatalogs(dialect) ? database.split(".")[0] : project,
  });
};

/** Why a credential can't be used there, or null. */
export const CredentialMismatch = (
  use: CredentialUse,
  credential: CredentialDoc,
): string | null => {
  if (!FitsUse(credential.type, use.kind)) {
    return `"${use.name}" is a credential of type ${credential.type}: it can't be used here.`;
  }
  if (use.kind === "lake") {
    return lakeMismatch(use, credential);
  }
  const models = (credential.models as string[]) || [];
  const isAi =
    use.kind === "ai" ||
    (use.kind === "translate" && credential.type !== "deepl");
  if (isAi && !models.length) {
    return `"${use.name}" has no models: name the ones that pipelines may use.`;
  }
  if (isAi && use.model && !models.includes(use.model)) {
    return `"${use.name}" doesn't allow the model ${use.model}.`;
  }
  if (isAi && credential.type === "google" && !credential.region) {
    return `"${use.name}" has no region, which Vertex AI needs.`;
  }
  if (
    use.kind === "storage" &&
    use.bucket &&
    !((credential.buckets as string[]) || []).includes(use.bucket)
  ) {
    return `"${use.name}" doesn't allow the bucket ${use.bucket}.`;
  }
  if (use.kind === "http" && IsNotConnected(credential)) {
    return `"${use.name}" isn't connected yet: someone must finish its guided setup.`;
  }
  if (use.kind === "http" && !use.url) {
    return `Enter the address of the step: "${use.name}" has none.`;
  }
  return use.kind === "http" && !IsHostAllowed(use.url || "", credential.hosts)
    ? `"${use.name}" may not be sent to this server: it isn't one of the credential's servers.`
    : null;
};

/** Databricks' own servers: the token goes nowhere else. */
export const ValidateDatabricksServer = (value: unknown): true | string =>
  typeof value === "string" &&
  /^[a-z0-9-]{1,60}(\.[a-z0-9-]{1,60})?\.(azuredatabricks\.net|databricks\.azure\.(cn|us)|(gcp\.|cloud\.)?databricks\.com|cloud\.databricks\.(us|mil))$/.test(
    value,
  )
    ? true
    : "Use the server of the workspace, without https://, e.g. adb-1234567890.7.azuredatabricks.net.";

export const ValidateHttpPath = (value: unknown): true | string =>
  typeof value === "string" &&
  /^\/?sql\/[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+){1,4}$/.test(value)
    ? true
    : "Use the HTTP path of the SQL warehouse, e.g. /sql/1.0/warehouses/abc123.";

export const ValidateGuid = (value: unknown): true | string =>
  typeof value === "string" &&
  /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value)
    ? true
    : "Use the ID, e.g. 12345678-90ab-cdef-1234-567890abcdef.";

/** The first part of the server of the SQL endpoint. */
export const ValidateSqlEndpoint = (value: unknown): true | string =>
  typeof value === "string" && /^[a-z0-9][a-z0-9-]{5,100}$/i.test(value)
    ? true
    : "Use only what comes before .datawarehouse.fabric.microsoft.com.";

/** Those that are only for a data lake need at least one, in the right form. */
export const ValidateLakeScopes = (
  value: unknown,
  type: unknown,
): true | string => {
  if (!["databricks", "fabric", "trino"].includes(type as string)) {
    return true;
  }
  const list = Array.isArray(value) ? value.map(String) : [];
  const dots = HasCatalogs(LAKE_DIALECTS[type as string]) ? [1] : [0, 1];
  return list.length &&
    list.every((d) => dots.includes(d.split(".").length - 1))
    ? true
    : type === "fabric"
      ? "Name the schemas that pipelines may use, e.g. dbo."
      : "Name the schemas that pipelines may use, with their catalog, e.g. main.sales.";
};

/** Where Athena writes; it can't be left out, and Kestra reads the rows there. */
export const ValidateQueryResults = (value: unknown): true | string =>
  typeof value === "string" &&
  /^s3:\/\/[a-z0-9][a-z0-9.-]{1,61}[a-z0-9](\/[A-Za-z0-9_.=-]+)*\/$/.test(
    value,
  ) &&
  !value.includes("..")
    ? true
    : "Use a folder in a bucket, with a / at the end, e.g. s3://my-bucket/athena/.";
