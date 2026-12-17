import type { Payload } from "mzinga";
import { MZingaLogger } from "../utils/MZingaLogger";
import { AUDIT_LOG_SLUG, AUDIT_WRITE_CONTEXT, ExpiresAt } from "./AuditLog";

// server.ts loads this module before Payload starts, so it must not import
// collections or configs (they pull in admin components that require .scss).
const ADMIN_OPERATIONS_SLUG = "admin-operations";

/** Startup: TTL index on `expiresAt`. */
export const StartAudit = async (payload: Payload) => {
  if (!payload?.collections?.[AUDIT_LOG_SLUG]) {
    return;
  }
  try {
    const model = (payload.db as any)?.collections?.[AUDIT_LOG_SLUG];
    await model?.collection?.createIndex(
      { expiresAt: 1 },
      { name: "audit_ttl", expireAfterSeconds: 0 },
    );
  } catch (error) {
    MZingaLogger.Instance?.warn(
      `[AUDIT] Could not create the TTL index: ${(error as Error)?.message}`,
    );
  }
};

/**
 * Id of a raw relationship value: a string, an ObjectId, a populated document
 * or a polymorphic { relationTo, value } reference. An ObjectId must not be
 * read through its `id` property, which holds the raw 12 bytes.
 */
export const RefId = (value: unknown): string | undefined => {
  if (value === null || value === undefined || value === "") {
    return undefined;
  }
  if (typeof value !== "object") {
    return String(value);
  }
  const ref = value as Record<string, any>;
  if (typeof ref.toHexString === "function") {
    return ref.toHexString();
  }
  if ("value" in ref) {
    return RefId(ref.value);
  }
  if ("_id" in ref) {
    return RefId(ref._id);
  }
  if (typeof ref.id === "string") {
    return ref.id;
  }
  return undefined;
};

/**
 * Copies the restart records of `admin-operations` (removed in apps 1.0) into
 * the audit log. Reads MongoDB directly: the collection is no longer in the
 * config, but its documents stay. Safe to re-run (legacyId). Run once at
 * startup by the legacy migrations (M2-1); throws so a failure is retried.
 */
export const ImportAdminOperations = async (
  payload: Payload,
  env: { [key: string]: string | undefined } = process.env,
): Promise<number> => {
  const operations = (await (payload.db as any).connection.db
    .collection(ADMIN_OPERATIONS_SLUG)
    .find({})
    .toArray()) as Array<Record<string, any>>;
  let imported = 0;
  for (const raw of operations) {
    const op: Record<string, any> = { ...raw, id: String(raw._id) };
    const existing = await payload.find({
      collection: AUDIT_LOG_SLUG,
      where: { legacyId: { equals: String(op.id) } },
      limit: 1,
      depth: 0,
      overrideAccess: true,
    } as any);
    if (existing?.totalDocs) {
      continue;
    }
    // Raw documents store relationships as { relationTo, value: ObjectId }.
    const userId = RefId(op.user);
    const expiresAt = ExpiresAt(env, new Date(op.createdAt || Date.now()));
    await payload.create({
      collection: AUDIT_LOG_SLUG,
      data: {
        action: op.operation || "unknown",
        outcome: "success",
        actor: userId ? { type: "user", id: userId } : { type: "system" },
        origin: userId ? `user:${userId}` : "system",
        summary: "Copied from admin-operations",
        details: {
          recordedAt: op.createdAt
            ? new Date(op.createdAt).toISOString()
            : null,
        },
        legacyId: String(op.id),
        ...(expiresAt ? { expiresAt } : {}),
      },
      overrideAccess: true,
      depth: 0,
      context: { [AUDIT_WRITE_CONTEXT]: true },
    } as any);
    imported++;
  }
  return imported;
};
