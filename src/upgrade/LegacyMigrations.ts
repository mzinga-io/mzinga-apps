import { randomBytes } from "crypto";
import os from "os";
import type { Payload } from "mzinga";
import { APPS_MIGRATIONS_COLLECTION } from "../customizations/CustomEntitiesConstants";
import { MZingaLogger } from "../utils/MZingaLogger";

/**
 * M2-1: Mzinga apps 2.0 runs the 0.x migrations itself at startup, so a
 * tenant can upgrade from any 0.x release. Each migration is idempotent,
 * runs on one process at a time (a claim in `apps-migrations`), is logged,
 * and is recorded as done so later starts skip it. A failed migration is
 * retried at the next start.
 *
 * Several pods may start together (api and backoffice replicas, or the
 * chart's migration Job and the pods). The claim makes one of them run a
 * migration; the others wait until it is done before they go on, so no pod
 * serves before the data is migrated. The process that runs a migration
 * renews its claim every few seconds: a claim that isn't renewed for
 * `STALE_CLAIM_MS` (its process died) is taken over by the next one.
 */
export type LegacyMigration = {
  name: string;
  /** Returns a one-line summary for the log and the record. */
  run: (payload: Payload) => Promise<string>;
};

type ClaimStatus = "running" | "done" | "failed" | "free";

type ClaimDoc = {
  _id: string;
  status: ClaimStatus;
  owner?: string;
  startedAt?: Date;
  heartbeatAt?: Date;
  completedAt?: Date;
  summary?: string;
  error?: string;
};

export type ClaimState = Pick<ClaimDoc, "status" | "owner" | "heartbeatAt">;

export interface MigrationClaims {
  /** True when this process may run the migration now. */
  Claim(name: string, now: Date): Promise<boolean>;
  Done(name: string, summary: string, now: Date): Promise<void>;
  Failed(name: string, error: string): Promise<void>;
  /** Renews this process's claim while the migration runs. */
  Heartbeat?(name: string, now: Date): Promise<void>;
  /** The current record, or null when there is none. */
  Status?(name: string): Promise<ClaimState | null>;
  /** Makes a lock claimable again (exclusive sections, not migrations). */
  Release?(name: string, now: Date): Promise<void>;
}

/** A claim that isn't renewed for this long is taken over (its process died). */
export const STALE_CLAIM_MS = 2 * 60 * 1000;
/** How often the running process renews its claim. */
export const HEARTBEAT_MS = 15 * 1000;
/** How often a waiting process checks the claim again. */
export const WAIT_POLL_MS = 2 * 1000;

/** Identifies this process in the claims it holds. */
export const PROCESS_OWNER = `${os.hostname()}:${process.pid}:${randomBytes(4).toString("hex")}`;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export function MongoMigrationClaims(
  payload: Payload,
  options: {
    /** `legacy:` for migrations, `lock:` for exclusive sections. */
    prefix?: string;
    owner?: string;
    staleMs?: number;
  } = {},
): MigrationClaims {
  const prefix = options.prefix ?? "legacy:";
  const owner = options.owner ?? PROCESS_OWNER;
  const staleMs = options.staleMs ?? STALE_CLAIM_MS;
  const ClaimId = (name: string) => `${prefix}${name}`;
  const collection = () =>
    (payload.db as any).connection.db.collection(
      APPS_MIGRATIONS_COLLECTION,
    ) as {
      findOneAndUpdate: (...args: unknown[]) => Promise<unknown>;
      updateOne: (...args: unknown[]) => Promise<unknown>;
      findOne: (...args: unknown[]) => Promise<unknown>;
    };
  return {
    async Claim(name, now) {
      const stale = new Date(now.getTime() - staleMs);
      try {
        const result = await collection().findOneAndUpdate(
          {
            _id: ClaimId(name),
            status: { $ne: "done" },
            $or: [
              { status: { $ne: "running" } },
              { heartbeatAt: { $lt: stale } },
              // Claims written before heartbeats existed.
              { heartbeatAt: { $exists: false }, startedAt: { $lt: stale } },
            ],
          },
          {
            $set: {
              status: "running",
              owner,
              startedAt: now,
              heartbeatAt: now,
            },
          },
          { upsert: true, returnDocument: "after" },
        );
        return Boolean(result);
      } catch (error) {
        // Duplicate key: the record exists and is done or held by another process.
        if ((error as { code?: number })?.code === 11000) {
          return false;
        }
        throw error;
      }
    },
    async Heartbeat(name, now) {
      await collection().updateOne(
        { _id: ClaimId(name), status: "running", owner },
        { $set: { heartbeatAt: now } },
      );
    },
    async Status(name) {
      const doc = (await collection().findOne(
        { _id: ClaimId(name) },
        { projection: { status: 1, owner: 1, heartbeatAt: 1 } },
      )) as ClaimDoc | null;
      return doc
        ? { status: doc.status, owner: doc.owner, heartbeatAt: doc.heartbeatAt }
        : null;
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
    async Release(name, now) {
      await collection().updateOne(
        { _id: ClaimId(name), owner },
        { $set: { status: "free", completedAt: now } },
      );
    },
  };
}

export type RunOptions = {
  heartbeatMs?: number;
  pollMs?: number;
  sleep?: (ms: number) => Promise<unknown>;
};

type Outcome = ClaimDoc["status"] | "skipped";

/**
 * Takes the claim, waiting while another process holds it. Returns
 * "claimed", "done" (done by another process) or "failed" (another process
 * just tried it and failed: retried at the next start, not by every waiting
 * pod in turn).
 */
async function ClaimOrWait(
  name: string,
  what: string,
  claims: MigrationClaims,
  now: () => Date,
  options: RunOptions,
): Promise<"claimed" | "done" | "failed"> {
  const pause = options.sleep ?? sleep;
  const pollMs = options.pollMs ?? WAIT_POLL_MS;
  let waitingSince: number | null = null;
  let lastLog = 0;
  for (;;) {
    if (waitingSince !== null && claims.Status) {
      // The process we waited for finished: done, or failed (then it is
      // retried at the next start, not by every waiting pod in turn).
      const finished = await claims.Status(name);
      if (finished?.status === "done") {
        return "done";
      }
      if (finished?.status === "failed") {
        return "failed";
      }
    }
    if (await claims.Claim(name, now())) {
      // Free, failed at an earlier start, or its holder stopped renewing it.
      return "claimed";
    }
    const state = claims.Status ? await claims.Status(name) : null;
    if (!state || state.status === "done") {
      return "done";
    }
    if (state.status === "failed" && waitingSince !== null) {
      return "failed";
    }
    if (state.status !== "running") {
      // Released or failed before we looked: claim again at once.
      if (state.status === "free" || state.status === "failed") {
        continue;
      }
      return "done";
    }
    const t = now().getTime();
    if (waitingSince === null) {
      waitingSince = t;
      lastLog = t;
      MZingaLogger.Instance?.info(
        `[MIGRATIONS] ${what} "${name}" is running on another instance (${state.owner ?? "unknown"}): waiting for it`,
      );
    } else if (t - lastLog >= 60 * 1000) {
      lastLog = t;
      MZingaLogger.Instance?.info(
        `[MIGRATIONS] Still waiting for ${what} "${name}" (${Math.round((t - waitingSince) / 1000)} s)`,
      );
    }
    if (!claims.Status) {
      // Without status we can't wait: behave as before (skip).
      return "done";
    }
    await pause(pollMs);
  }
}

/** Renews the claim until stopped. */
function KeepAlive(
  name: string,
  claims: MigrationClaims,
  now: () => Date,
  options: RunOptions,
): () => void {
  if (!claims.Heartbeat) {
    return () => undefined;
  }
  const timer = setInterval(() => {
    claims.Heartbeat!(name, now()).catch((error) =>
      MZingaLogger.Instance?.warn(
        `[MIGRATIONS] Could not renew the claim of "${name}": ${(error as Error)?.message}`,
      ),
    );
  }, options.heartbeatMs ?? HEARTBEAT_MS);
  timer.unref?.();
  return () => clearInterval(timer);
}

/**
 * Runs each pending migration once, in order. A migration another process is
 * running is waited for, so when this returns every migration is done,
 * failed (retried at the next start) or was skipped because the claim
 * couldn't be checked. Never throws.
 */
export async function RunLegacyMigrations(
  payload: Payload,
  migrations: LegacyMigration[],
  claims: MigrationClaims = MongoMigrationClaims(payload),
  now: () => Date = () => new Date(),
  options: RunOptions = {},
): Promise<Record<string, Outcome>> {
  const outcome: Record<string, Outcome> = {};
  for (const migration of migrations) {
    let claim: "claimed" | "done" | "failed";
    try {
      claim = await ClaimOrWait(
        migration.name,
        "migration",
        claims,
        now,
        options,
      );
    } catch (error) {
      MZingaLogger.Instance?.warn(
        `[MIGRATIONS] Could not check "${migration.name}": ${(error as Error)?.message}`,
      );
      outcome[migration.name] = "skipped";
      continue;
    }
    if (claim === "done") {
      outcome[migration.name] = "skipped";
      continue;
    }
    if (claim === "failed") {
      MZingaLogger.Instance?.warn(
        `[MIGRATIONS] "${migration.name}" failed on another instance; it is retried at the next start`,
      );
      outcome[migration.name] = "failed";
      continue;
    }
    const stop = KeepAlive(migration.name, claims, now, options);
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
    } finally {
      stop();
    }
  }
  return outcome;
}

/**
 * Runs `fn` on one process at a time (for startup steps that run at every
 * start, such as the custom entity file import). Waits while another process
 * holds the lock. If the lock can't be checked, runs `fn` anyway. Rethrows
 * what `fn` throws.
 */
export async function RunExclusive<T>(
  payload: Payload,
  name: string,
  fn: () => Promise<T>,
  claims: MigrationClaims = MongoMigrationClaims(payload, { prefix: "lock:" }),
  now: () => Date = () => new Date(),
  options: RunOptions = {},
): Promise<T> {
  let held = false;
  try {
    for (;;) {
      const claim = await ClaimOrWait(
        name,
        "startup step",
        claims,
        now,
        options,
      );
      if (claim === "claimed") {
        held = true;
        break;
      }
      // A lock is never "done": a "failed" one is free to take.
      if (!claims.Status) {
        break;
      }
    }
  } catch (error) {
    MZingaLogger.Instance?.warn(
      `[MIGRATIONS] Could not take the lock "${name}", going on without it: ${(error as Error)?.message}`,
    );
  }
  const stop = held ? KeepAlive(name, claims, now, options) : () => undefined;
  try {
    return await fn();
  } finally {
    stop();
    if (held) {
      await claims
        .Release?.(name, now())
        .catch((error) =>
          MZingaLogger.Instance?.warn(
            `[MIGRATIONS] Could not release the lock "${name}": ${(error as Error)?.message}`,
          ),
        );
    }
  }
}
