import os from "os";
import type { Payload } from "mzinga";
import type { ServedDefinition } from "../customizations/CustomEntitiesSync";
import { MZingaLogger } from "../utils/MZingaLogger";

/**
 * Raw MongoDB collection, not a mzinga collection: a heartbeat every few
 * seconds from every pod must not fire webhooks, events or audit records.
 */
export const ADMIN_INSTANCES_COLLECTION = "admin-instances";
const DEFAULT_INTERVAL_MS = 15_000;
/** Stopped instances are deleted after an hour. */
export const INSTANCE_TTL_SECONDS = 3600;

export type InstanceDoc = {
  _id: string;
  hostname: string;
  version: string;
  startedAt: Date;
  heartbeatAt: Date;
  /** Custom entity definitions this instance serves (slug → hash, live). */
  definitions: Record<string, ServedDefinition>;
};

type MongoCollection = {
  updateOne: (
    filter: object,
    update: object,
    options: object,
  ) => Promise<unknown>;
  deleteOne: (filter: object) => Promise<unknown>;
  find: (filter: object) => { toArray: () => Promise<InstanceDoc[]> };
  createIndex: (keys: object, options: object) => Promise<unknown>;
};

const Collection = (payload: Payload): MongoCollection | null =>
  (payload?.db as any)?.connection?.db?.collection?.(
    ADMIN_INSTANCES_COLLECTION,
  ) || null;

export const HeartbeatInterval = (
  env: Record<string, string | undefined> = {},
): number => {
  const parsed = Number(env.INSTANCE_HEARTBEAT_INTERVAL_MS);
  return Number.isFinite(parsed) && parsed >= 1000
    ? parsed
    : DEFAULT_INTERVAL_MS;
};

/** An instance counts as running while its last heartbeat is younger than this. */
export const AliveWindow = (intervalMs: number) => intervalMs * 3;

/** Instances whose heartbeat is recent, oldest first. */
export const LoadAliveInstances = async (
  payload: Payload,
  intervalMs = HeartbeatInterval(process.env),
  now = new Date(),
): Promise<InstanceDoc[]> => {
  const collection = Collection(payload);
  if (!collection) {
    return [];
  }
  const since = new Date(now.getTime() - AliveWindow(intervalMs));
  const docs = await collection
    .find({ heartbeatAt: { $gte: since } })
    .toArray();
  return docs.sort((a, b) => +new Date(a.startedAt) - +new Date(b.startedAt));
};

/**
 * Records in `admin-instances` that this instance is running and which
 * custom entity definitions it serves (LR3): a definition is applied when
 * every running instance serves its current version.
 */
export class InstanceHeartbeat {
  private timer: NodeJS.Timeout | null = null;
  private payload: Payload | null = null;
  private readonly startedAt = new Date();
  readonly id: string;

  constructor(
    private readonly served: () => Record<string, ServedDefinition>,
    private readonly options: {
      intervalMs?: number;
      version?: string;
      id?: string;
    } = {},
  ) {
    this.id = options.id || `${os.hostname()}:${process.pid}`;
  }

  async Start(payload: Payload): Promise<void> {
    this.payload = payload;
    const collection = Collection(payload);
    if (!collection) {
      MZingaLogger.Instance?.warn(
        "[INSTANCES] No MongoDB connection: heartbeat disabled",
      );
      return;
    }
    const intervalMs = this.options.intervalMs ?? DEFAULT_INTERVAL_MS;
    // Stopped pods disappear by themselves. A fixed TTL: liveness comes from
    // heartbeatAt, and a TTL that follows the interval would conflict with
    // the existing index whenever the interval changes.
    await collection
      .createIndex(
        { heartbeatAt: 1 },
        { expireAfterSeconds: INSTANCE_TTL_SECONDS },
      )
      .catch((error) =>
        MZingaLogger.Instance?.warn(
          `[INSTANCES] TTL index not created: ${error}`,
        ),
      );
    await this.Beat();
    this.timer = setInterval(() => void this.Beat(), intervalMs);
    this.timer.unref?.();
  }

  /** Writes the heartbeat now (also called after each custom entity change). Never throws. */
  async Beat(): Promise<void> {
    const collection = this.payload ? Collection(this.payload) : null;
    if (!collection) {
      return;
    }
    try {
      await collection.updateOne(
        { _id: this.id },
        {
          $set: {
            hostname: os.hostname(),
            version: this.options.version || "",
            startedAt: this.startedAt,
            heartbeatAt: new Date(),
            definitions: this.served(),
          },
        },
        { upsert: true },
      );
    } catch (error) {
      MZingaLogger.Instance?.warn(`[INSTANCES] Heartbeat failed: ${error}`);
    }
  }

  /** Stops the heartbeat and removes this instance from the list. */
  async Stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    const collection = this.payload ? Collection(this.payload) : null;
    this.payload = null;
    await collection?.deleteOne({ _id: this.id }).catch(() => undefined);
  }
}
