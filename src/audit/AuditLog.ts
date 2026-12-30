import type { Payload } from "mzinga";
import { ResolveEventContext } from "../events/EventContext";
import { MZingaLogger } from "../utils/MZingaLogger";
import { TransactionSession } from "../utils/TransactionUtils";
import { StreamAudit } from "./AuditStream";

/**
 * Append-only audit log (decision AO1). Entries are written only by Mzinga's
 * own code through the Local API with the write context set; no REST, GraphQL
 * or admin UI path can create, update or delete them.
 */
export const AUDIT_LOG_SLUG = "audit-log";
/** Local API context flag that allows creating an entry. */
export const AUDIT_WRITE_CONTEXT = "mzingaAuditWrite";
/** Local API context key: names the action instead of create/update/delete. */
export const AUDIT_ACTION_CONTEXT = "mzingaAuditAction";
/** Local API context key: extra details for the entry of this write. */
export const AUDIT_DETAILS_CONTEXT = "mzingaAuditDetails";

/** Local API context flag: the account itself changes its password at login. */
export const AUDIT_OWN_PASSWORD_CONTEXT = "mzingaAuditOwnPassword";

export const DEFAULT_RETENTION_DAYS = 365;

export type AuditOutcome = "success" | "failure";

export type AuditActor = {
  type: "user" | "api-client" | "api-key" | "system" | "anonymous";
  id?: string;
  label?: string;
};

export type AuditChange = { field: string; from?: unknown; to?: unknown };

export type AuditEntry = {
  action: string;
  collection?: string;
  documentId?: string;
  outcome?: AuditOutcome;
  /**
   * An administration action (AO7): the default, because operations and
   * changes to administration collections are. False for content and logins.
   */
  administration?: boolean;
  summary?: string;
  changes?: AuditChange[];
  details?: Record<string, unknown>;
};

type Caller = {
  id?: string | number;
  name?: string;
  email?: string;
  collection?: string;
  _strategy?: string;
} | null;

/** Field names whose values are never recorded. */
export const REDACTED = "[redacted]";
const SECRET_FIELD =
  /(secret|password|passwd|token|apikey|api_key|^key$|hash|salt|credential|signing|private)/i;
export const IsSecretField = (name: string) => SECRET_FIELD.test(name);
/** A yes or no is a setting, never a secret (`apiKeySelfService`, `enableAPIKey`). */
const HoldsSecret = (name: string, value: unknown) =>
  typeof value !== "boolean" && IsSecretField(name);

const MAX_VALUE_LENGTH = 300;
const IGNORED_FIELDS = new Set(["updatedAt", "createdAt", "id", "_id", "__v"]);

export const ActorOf = (
  user: Caller | undefined,
  anonymous = false,
): AuditActor => {
  if (!user) {
    return { type: anonymous ? "anonymous" : "system" };
  }
  const id = user.id !== undefined ? String(user.id) : undefined;
  if (user.collection === "api-clients") {
    return { type: "api-client", id, label: user.name || id };
  }
  if (user._strategy === "api-key") {
    return { type: "api-key", id, label: user.email || id };
  }
  return { type: "user", id, label: user.email || id };
};

/** Values as recorded: secrets redacted, long values truncated, relations as ids. */
export const RecordedValue = (field: string, value: unknown): unknown => {
  if (value === undefined) {
    return undefined;
  }
  if (HoldsSecret(field, value)) {
    return REDACTED;
  }
  const normalized = Normalize(value);
  const json = JSON.stringify(normalized);
  if (json !== undefined && json.length > MAX_VALUE_LENGTH) {
    return `${json.slice(0, MAX_VALUE_LENGTH)}…`;
  }
  return normalized;
};

/**
 * Populated relations become their ids, so diffs don't depend on depth.
 * Secret keys inside objects are redacted unless `redact` is false (used only
 * to detect changes, never recorded).
 */
const Normalize = (value: unknown, redact = true): unknown => {
  if (Array.isArray(value)) {
    return value.map((v) => Normalize(v, redact));
  }
  if (value && typeof value === "object") {
    const object = value as Record<string, unknown>;
    if ("id" in object && ("createdAt" in object || "updatedAt" in object)) {
      return object.id;
    }
    if ("relationTo" in object && "value" in object) {
      return {
        relationTo: object.relationTo,
        value: Normalize(object.value, redact),
      };
    }
    return Object.fromEntries(
      Object.entries(object).map(([k, v]) => [
        k,
        redact && HoldsSecret(k, v) ? REDACTED : Normalize(v, redact),
      ]),
    );
  }
  return value;
};

/** Top-level fields that differ between two versions of a document. */
export const Diff = (
  before: Record<string, unknown> | undefined,
  after: Record<string, unknown> | undefined,
  only?: string[],
): AuditChange[] => {
  const fields = Array.from(
    new Set([...Object.keys(before || {}), ...Object.keys(after || {})]),
  );
  const changes: AuditChange[] = [];
  for (const field of fields) {
    if (IGNORED_FIELDS.has(field) || (only && !only.includes(field))) {
      continue;
    }
    const from = before?.[field];
    const to = after?.[field];
    if (
      JSON.stringify(Normalize(from, false)) ===
      JSON.stringify(Normalize(to, false))
    ) {
      continue;
    }
    changes.push({
      field,
      ...(from !== undefined ? { from: RecordedValue(field, from) } : {}),
      ...(to !== undefined ? { to: RecordedValue(field, to) } : {}),
    });
  }
  return changes.sort((a, b) => a.field.localeCompare(b.field));
};

export const RetentionDays = (env: { [key: string]: string | undefined }) => {
  const raw = env.AUDIT_LOG_RETENTION_DAYS;
  if (raw === undefined || raw === "") {
    return DEFAULT_RETENTION_DAYS;
  }
  const days = Number(raw);
  return Number.isFinite(days) && days >= 0
    ? Math.floor(days)
    : DEFAULT_RETENTION_DAYS;
};

export const ExpiresAt = (
  env: { [key: string]: string | undefined },
  now: Date = new Date(),
): string | undefined => {
  const days = RetentionDays(env);
  return days > 0
    ? new Date(now.getTime() + days * 86_400_000).toISOString()
    : undefined;
};

type RecordOptions = {
  /** The request of the change: the entry joins its transaction. */
  req?: any;
  user?: Caller;
  context?: unknown;
  env?: { [key: string]: string | undefined };
};

/** The data of an entry, from the change and who made it. */
export const BuildEntry = (entry: AuditEntry, options: RecordOptions) => {
  const user = options.user !== undefined ? options.user : options.req?.user;
  const eventContext = ResolveEventContext({
    req: {
      user,
      payloadAPI: options.req?.payloadAPI,
      context: options.req?.context,
    },
    context: options.context,
  });
  const expiresAt = ExpiresAt(options.env || process.env);
  return {
    action: entry.action,
    ...(entry.collection ? { collectionSlug: entry.collection } : {}),
    ...(entry.documentId !== undefined
      ? { documentId: String(entry.documentId) }
      : {}),
    outcome: entry.outcome || "success",
    administration: entry.administration ?? true,
    // Without a user, a request is anonymous; the Local API is Mzinga itself.
    actor: ActorOf(
      user,
      Boolean(options.req) && options.req.payloadAPI !== "local",
    ),
    origin: eventContext.origin,
    ...(eventContext.correlationId
      ? { correlationId: eventContext.correlationId }
      : {}),
    ...(entry.summary ? { summary: entry.summary } : {}),
    ...(entry.changes?.length ? { changes: entry.changes } : {}),
    ...(entry.details ? { details: entry.details } : {}),
    ...(expiresAt ? { expiresAt } : {}),
  };
};

/**
 * Writes an entry. With `req`, the entry is part of the change's transaction,
 * so a rolled-back change leaves no entry.
 *
 * Outside a transaction a failed write is logged and doesn't fail the change.
 * Inside one it is logged and thrown: the failed insert has already rolled
 * back the shared transaction, so the change can't be saved either, and
 * swallowing the error would report as saved a change that was not.
 */
export const RecordAudit = async (
  payload: Payload | undefined,
  entry: AuditEntry,
  options: RecordOptions = {},
): Promise<void> => {
  if (!payload?.collections?.[AUDIT_LOG_SLUG]) {
    return;
  }
  const inTransaction = Boolean(await TransactionSession(options.req));
  const data = BuildEntry(entry, options);
  let stored: Record<string, unknown> = data;
  try {
    stored = (await payload.create({
      collection: AUDIT_LOG_SLUG,
      data,
      overrideAccess: true,
      depth: 0,
      // A child of the change's request: same transaction, but the Local API
      // sets context and locale on the child, not on the caller's request.
      ...(options.req ? { req: Object.create(options.req) } : {}),
      context: { [AUDIT_WRITE_CONTEXT]: true },
    } as any)) as unknown as Record<string, unknown>;
  } catch (error) {
    MZingaLogger.Instance?.error(
      `[AUDIT] Could not record ${entry.action} on ${entry.collection || "-"}/${entry.documentId || "-"}: ${(error as Error)?.message}`,
    );
    if (inTransaction) {
      throw error;
    }
  }
  // Also when the entry couldn't be stored: the change was made.
  await StreamAudit(stored || data, options.req, options.env);
};
