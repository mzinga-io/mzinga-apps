/**
 * Event subscriptions (decisions ES1–ES8): one document per subscription in
 * the `event-subscriptions` collection. Shared by the collection, the
 * registry, the management API and the migration script; no Mzinga imports,
 * so it is safe in the admin bundle.
 */
export const EVENT_SUBSCRIPTIONS_SLUG = "event-subscriptions";

/** Type (and RabbitMQ routing key) of the events sent by "Send test event". */
export const TEST_EVENT_TYPE = "mzinga.test";

/**
 * `req.context` key where collection hooks leave values for the management
 * API response only, such as a newly generated signing secret (shown once).
 */
export const RESPONSE_EXTRAS_CONTEXT = "mzingaResponseExtras";

/** `req.context` flag that lets Mzinga's own code write the encrypted secrets. */
export const SECRET_WRITE_CONTEXT = "mzingaSecretWrite";

/** `req.context` flag that allows changing a subscription owned by a pipeline (ES4). */
export const MANAGED_WRITE_CONTEXT = "mzingaManagedWrite";

export type SubscriptionTarget =
  { type: "http"; url: string } | { type: "rabbitmq" };

/** Encrypted signing secret (ES3). Never returned by the API. */
export type StoredSecret = {
  version: number;
  keyId: string;
  iv: string;
  ciphertext: string;
  tag: string;
  createdAt: string;
  /** Set on the previous secret during a rotation: it stops signing then. */
  expiresAt?: string | null;
};

/** The stored document. */
export type EventSubscriptionDoc = {
  id: string;
  key: string;
  description?: string | null;
  enabled?: boolean | null;
  collectionSlug: string;
  field?: string | null;
  events: string[];
  targetType: "http" | "rabbitmq";
  url?: string | null;
  envelopeVersion?: string | number | null;
  signingEnabled?: boolean | null;
  signingSecrets?: StoredSecret[] | null;
  secretVersion?: number | null;
  rotatedAt?: string | null;
  managedBy?: string | null;
  createdAt?: string;
  updatedAt?: string;
};

/** The resource exposed by the management API (design §4). */
export type EventSubscriptionResource = {
  id: string;
  key: string;
  description: string | null;
  enabled: boolean;
  source: "api" | "env" | "admin-webhooks";
  collection: string;
  field: string | null;
  events: string[];
  target: SubscriptionTarget;
  envelopeVersion: 1 | 2;
  signing: {
    enabled: boolean;
    secretVersion: number | null;
    rotatedAt: string | null;
  };
  managedBy: string | null;
  createdAt?: string;
  updatedAt?: string;
};

export const IsEnabled = (doc: Pick<EventSubscriptionDoc, "enabled">) =>
  doc.enabled !== false;

export const EnvelopeVersionOf = (value: unknown): 1 | 2 =>
  String(value ?? "").trim() === "2" ? 2 : 1;

const KEY_PATTERN = /^[a-z0-9][a-z0-9-]{0,62}[a-z0-9]$|^[a-z0-9]$/;

export const IsValidKey = (value: unknown): value is string =>
  typeof value === "string" && KEY_PATTERN.test(value);

/** Lower-case slug, at most 64 characters, from any text. */
export const SlugifyKey = (value: string): string =>
  value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64)
    .replace(/-+$/g, "") || "subscription";

/** Scheme, host and path only: never credentials or the query string. */
export const SafeUrl = (url: string): string => {
  try {
    const { protocol, host, pathname } = new URL(url);
    return `${protocol}//${host}${pathname}`;
  } catch {
    return "<invalid url>";
  }
};

export const ToResource = (
  doc: EventSubscriptionDoc,
): EventSubscriptionResource => ({
  id: String(doc.id),
  key: doc.key,
  description: doc.description || null,
  enabled: IsEnabled(doc),
  source: "api",
  collection: doc.collectionSlug,
  field: doc.field || null,
  events: [...(doc.events || [])],
  target:
    doc.targetType === "http"
      ? { type: "http", url: doc.url || "" }
      : { type: "rabbitmq" },
  envelopeVersion: EnvelopeVersionOf(doc.envelopeVersion),
  signing: {
    enabled: Boolean(doc.signingEnabled),
    secretVersion: doc.secretVersion ?? null,
    rotatedAt: doc.rotatedAt || null,
  },
  managedBy: doc.managedBy || null,
  createdAt: doc.createdAt,
  updatedAt: doc.updatedAt,
});

/**
 * Document fields from an API resource (create, replace or patch). Only the
 * fields present in the input are returned; `id`, `source`, `managedBy`,
 * `signing.secretVersion` and timestamps are read-only.
 */
export const FromResource = (
  input: Partial<EventSubscriptionResource> & Record<string, unknown>,
): Partial<EventSubscriptionDoc> => {
  const data: Partial<EventSubscriptionDoc> = {};
  if ("key" in input) data.key = input.key as string;
  if ("description" in input) data.description = input.description ?? null;
  if ("enabled" in input) data.enabled = input.enabled !== false;
  if ("collection" in input) data.collectionSlug = input.collection as string;
  if ("field" in input) data.field = input.field || null;
  if ("events" in input) data.events = input.events as string[];
  if ("target" in input && input.target) {
    const target = input.target as SubscriptionTarget;
    data.targetType = target.type;
    data.url = target.type === "http" ? target.url : null;
  }
  if ("envelopeVersion" in input) {
    data.envelopeVersion = String(input.envelopeVersion ?? "2");
  }
  if ("signing" in input && input.signing) {
    data.signingEnabled = Boolean(
      (input.signing as { enabled?: boolean }).enabled,
    );
  }
  // managedBy is set only by Mzinga's own code (pipelines), never from input.
  return data;
};

/**
 * HTTP target policy (ES6). Unset variables mean no restriction (today's
 * behaviour). `HOOKS_ALLOWED_URL_PATTERNS`: comma-separated host globs
 * (`*.example.com`, `erp.example.com`, `*`); `HOOKS_REQUIRE_HTTPS=true`
 * rejects `http://` except for hosts matched by an allow pattern.
 */
export const CheckUrlPolicy = (
  url: string,
  env: Record<string, unknown> = {},
): string | null => {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return "URL is not valid";
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return "URL must start with http:// or https://";
  }
  const patterns = String(env.HOOKS_ALLOWED_URL_PATTERNS ?? "")
    .split(",")
    .map((p) => p.trim().toLowerCase())
    .filter(Boolean);
  const host = parsed.hostname.toLowerCase();
  const allowed = patterns.some((pattern) => HostMatches(pattern, host));
  if (patterns.length && !allowed) {
    return `Host "${host}" is not allowed by HOOKS_ALLOWED_URL_PATTERNS`;
  }
  const requireHttps = ["true", "1", "yes", "on"].includes(
    String(env.HOOKS_REQUIRE_HTTPS ?? "")
      .trim()
      .toLowerCase(),
  );
  if (requireHttps && parsed.protocol === "http:" && !allowed) {
    return "HTTPS is required (HOOKS_REQUIRE_HTTPS)";
  }
  return null;
};

const HostMatches = (pattern: string, host: string): boolean => {
  if (pattern === "*") return true;
  if (pattern.startsWith("*.")) {
    const suffix = pattern.slice(1);
    return host.endsWith(suffix) && host.length > suffix.length;
  }
  return host === pattern;
};
