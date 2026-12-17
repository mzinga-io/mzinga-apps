import type { Payload } from "mzinga";
import { APPS_MIGRATIONS_COLLECTION } from "../customizations/CustomEntitiesConstants";
import { MZingaLogger } from "../utils/MZingaLogger";

/**
 * M2-1: Mzinga apps 1.0 runs the 1.x migrations itself at startup, so a
 * tenant can upgrade from any 0.x release. Each migration is idempotent,
 * runs on one pod at a time (a claim in `apps-migrations`), is logged, and is
 * recorded as done so later starts skip it. A failed migration is retried at
 * the next start.
 */
export type LegacyMigration = {
  name: string;
  /** Returns a one-line summary for the log and the record. */
  run: (payload: Payload) => Promise<string>;
};

type ClaimDoc = {
  _id: string;
  status: "running" | "done" | "failed";
  startedAt?: Date;
  completedAt?: Date;
  summary?: string;
  error?: string;
};

export interface MigrationClaims {
  /** True when this process may run the migration now. */
  Claim(name: string, now: Date): Promise<boolean>;
  Done(name: string, summary: string, now: Date): Promise<void>;
  Failed(name: string, error: string): Promise<void>;
}

/** A crashed pod's claim is taken over after this long. */
export const STALE_CLAIM_MS = 10 * 60 * 1000;

const ClaimId = (name: string) => `legacy:${name}`;

export function MongoMigrationClaims(payload: Payload): MigrationClaims {
  const collection = () =>
    (payload.db as any).connection.db.collection(
      APPS_MIGRATIONS_COLLECTION,
    ) as {
      findOneAndUpdate: (...args: unknown[]) => Promise<unknown>;
      updateOne: (...args: unknown[]) => Promise<unknown>;
    };
  return {
    async Claim(name, now) {
      try {
        const result = await collection().findOneAndUpdate(
          {
            _id: ClaimId(name),
            status: { $ne: "done" },
            $or: [
              { status: { $ne: "running" } },
              { startedAt: { $lt: new Date(now.getTime() - STALE_CLAIM_MS) } },
            ],
          },
          { $set: { status: "running", startedAt: now } },
          { upsert: true, returnDocument: "after" },
        );
        return Boolean(result);
      } catch (error) {
        // Duplicate key: the record exists and is done or held by another pod.
        if ((error as { code?: number })?.code === 11000) {
          return false;
        }
        throw error;
      }
    },
    async Done(name, summary, now) {
      await collection().updateOne(
        { _id: ClaimId(name) },
        {
          $set: { status: "done", completedAt: now, summary },
          $unset: { error: "" },
        },
      );
    },
    async Failed(name, error) {
      await collection().updateOne(
        { _id: ClaimId(name) },
        { $set: { status: "failed", error: error.slice(0, 500) } },
      );
    },
  };
}

/** Runs each pending migration once. Never throws. */
export async function RunLegacyMigrations(
  payload: Payload,
  migrations: LegacyMigration[],
  claims: MigrationClaims = MongoMigrationClaims(payload),
  now: () => Date = () => new Date(),
): Promise<Record<string, ClaimDoc["status"] | "skipped">> {
  const outcome: Record<string, ClaimDoc["status"] | "skipped"> = {};
  for (const migration of migrations) {
    try {
      if (!(await claims.Claim(migration.name, now()))) {
        outcome[migration.name] = "skipped";
        continue;
      }
    } catch (error) {
      MZingaLogger.Instance?.warn(
        `[MIGRATIONS] Could not check "${migration.name}": ${(error as Error)?.message}`,
      );
      outcome[migration.name] = "skipped";
      continue;
    }
    try {
      const summary = await migration.run(payload);
      await claims.Done(migration.name, summary, now());
      MZingaLogger.Instance?.info(`[MIGRATIONS] ${migration.name}: ${summary}`);
      outcome[migration.name] = "done";
    } catch (error) {
      const message = (error as Error)?.message || String(error);
      MZingaLogger.Instance?.error(
        `[MIGRATIONS] ${migration.name} failed (retried at the next start): ${message}`,
      );
      await claims.Failed(migration.name, message).catch(() => undefined);
      outcome[migration.name] = "failed";
    }
  }
  return outcome;
}
