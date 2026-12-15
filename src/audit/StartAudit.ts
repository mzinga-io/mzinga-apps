import type { Payload } from "mzinga";
import { MZingaLogger } from "../utils/MZingaLogger";
import { AUDIT_LOG_SLUG, AUDIT_WRITE_CONTEXT, ExpiresAt } from "./AuditLog";

// server.ts loads this module before Payload starts, so it must not import
// collections or configs (they pull in admin components that require .scss).
const ADMIN_OPERATIONS_SLUG = "admin-operations";

/**
 * Startup: TTL index on `expiresAt`, then copies the restart records of
 * `admin-operations` (retired in 2.0) into the audit log, once.
 */
export const StartAudit = async (
  payload: Payload,
  env: { [key: string]: string | undefined } = process.env,
) => {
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
  await ImportAdminOperations(payload, env);
};

export const ImportAdminOperations = async (
  payload: Payload,
  env: { [key: string]: string | undefined } = process.env,
): Promise<number> => {
  if (!payload?.collections?.[ADMIN_OPERATIONS_SLUG]) {
    return 0;
  }
  let imported = 0;
  try {
    const operations = await payload.find({
      collection: ADMIN_OPERATIONS_SLUG,
      depth: 0,
      overrideAccess: true,
      pagination: false,
    } as any);
    for (const op of operations?.docs || []) {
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
      const userId =
        typeof op.user === "object" && op.user
          ? String((op.user as any).value?.id ?? (op.user as any).value ?? "")
          : op.user
            ? String(op.user)
            : undefined;
      const expiresAt = ExpiresAt(
        env,
        new Date((op.createdAt as string) || Date.now()),
      );
      await payload.create({
        collection: AUDIT_LOG_SLUG,
        data: {
          action: op.operation || "unknown",
          outcome: "success",
          actor: userId ? { type: "user", id: userId } : { type: "system" },
          origin: userId ? `user:${userId}` : "system",
          summary: "Copied from admin-operations",
          details: { recordedAt: op.createdAt },
          legacyId: String(op.id),
          ...(expiresAt ? { expiresAt } : {}),
        },
        overrideAccess: true,
        depth: 0,
        context: { [AUDIT_WRITE_CONTEXT]: true },
      } as any);
      imported++;
    }
    if (imported) {
      MZingaLogger.Instance?.info(
        `[AUDIT] Copied ${imported} admin-operations record(s) into the audit log`,
      );
    }
  } catch (error) {
    MZingaLogger.Instance?.warn(
      `[AUDIT] Could not copy admin-operations records: ${(error as Error)?.message}`,
    );
  }
  return imported;
};
