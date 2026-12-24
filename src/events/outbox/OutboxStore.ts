/**
 * Transactional outbox (Phase 2, decision D1; v2 only in 1.x, decision EV1).
 *
 * The dispatcher inserts one record per event, in the same MongoDB
 * transaction as the write that caused it: if the write rolls back, the
 * record disappears with it. The relay (OutboxRelay) then delivers each
 * destination at least once. Records live in a plain MongoDB collection, not
 * a Mzinga collection, so they add no API, GraphQL type or backoffice screen.
 */
export const OUTBOX_COLLECTION = "mzinga_outbox";
export const DEFAULT_RETENTION_DAYS = 7;

/** `cancelled`: the subscription was disabled or deleted before delivery (ES5). */
export type DestinationStatus = "pending" | "delivered" | "dead" | "cancelled";
export type RecordStatus = "pending" | "delivered" | "dead" | "cancelled";

export type OutboxDestination = {
  /** Position in the record, stable for the record's lifetime. */
  index: number;
  target:
    { type: "rabbitmq" } | { type: "http"; url: string } | { type: "pipeline" };
  envelopeVersion: 1 | 2;
  source: "env" | "db" | "subscription" | "pipeline";
  /** Id of the event subscription or of the pipeline. */
  subscriptionId?: string;
  subscriptionKey?: string;
  status: DestinationStatus;
  attempts: number;
  nextAttemptAt: Date;
  lastError?: string;
  lastStatusCode?: number;
  /** Duration of the last attempt, in milliseconds. */
  lastLatencyMs?: number;
  deliveredAt?: Date;
};

export type OutboxRecord = {
  /** Envelope id for v2; also the record's identity. */
  eventId: string;
  /** Routing key, e.g. HOOKSURL_STORIES_AFTERCHANGE. */
  type: string;
  subject?: string;
  /** Exact JSON of the v2 envelope, when the event has v2 destinations. */
  v2Body?: string;
  /** Exact JSON of the v1 payload, when v1 goes through the outbox (opt-in). */
  v1Body?: string;
  destinations: OutboxDestination[];
  status: RecordStatus;
  /** Earliest nextAttemptAt of the pending destinations. */
  nextAttemptAt: Date;
  lease?: { owner: string; until: Date } | null;
  createdAt: Date;
  updatedAt: Date;
  /** Set when every destination is delivered; the TTL index removes the record then. */
  expiresAt?: Date;
};

/** The subset of the MongoDB driver collection used here. */
export type OutboxCollection = {
  createIndex(keys: object, options: object): Promise<unknown>;
  insertOne(doc: OutboxRecord, options?: object): Promise<unknown>;
  findOneAndUpdate(
    filter: object,
    update: object,
    options: object,
  ): Promise<unknown>;
  updateOne(
    filter: object,
    update: object,
  ): Promise<{ matchedCount?: number; modifiedCount?: number }>;
  countDocuments(filter: object): Promise<number>;
  updateMany?(
    filter: object,
    update: object,
    options?: object,
  ): Promise<{ matchedCount?: number; modifiedCount?: number }>;
  find?(
    filter: object,
    options?: object,
  ): { toArray(): Promise<OutboxRecord[]> };
  findOne(filter: object, options?: object): Promise<OutboxRecord | null>;
  watch?(pipeline: object[], options?: object): OutboxChangeStream;
};

export type OutboxChangeStream = {
  on(
    event: "change" | "error" | "close",
    listener: (arg?: unknown) => void,
  ): unknown;
  close(): Promise<unknown>;
};

/** A MongoDB ClientSession, as far as the outbox needs it. */
export type OutboxSession = { inTransaction(): boolean };

/** The driver returns either the document or `{ value }`, depending on its version. */
const unwrap = (result: unknown): OutboxRecord | null => {
  if (!result) return null;
  const value = (result as { value?: unknown; eventId?: unknown }).eventId
    ? result
    : (result as { value?: unknown }).value;
  return (value as OutboxRecord) || null;
};

/** A finished record: dead if any destination died, cancelled if all were cancelled. */
export const RecordStatusOf = (
  destinations: OutboxDestination[],
): RecordStatus => {
  if (destinations.some((d) => d.status === "pending")) return "pending";
  if (destinations.some((d) => d.status === "dead")) return "dead";
  if (
    destinations.length &&
    destinations.every((d) => d.status === "cancelled")
  ) {
    return "cancelled";
  }
  return "delivered";
};

const CreatedRange = (range: { since?: Date; until?: Date }) =>
  range.since || range.until
    ? {
        createdAt: {
          ...(range.since ? { $gte: range.since } : {}),
          ...(range.until ? { $lte: range.until } : {}),
        },
      }
    : {};

export class OutboxStore {
  private indexes: Promise<unknown> | null = null;

  constructor(
    private readonly collection: () => OutboxCollection,
    private readonly retentionDays = DEFAULT_RETENTION_DAYS,
    private readonly now: () => Date = () => new Date(),
  ) {}

  Collection(): OutboxCollection {
    return this.collection();
  }

  /**
   * Creates the indexes once per process. Index builds can't run inside a
   * transaction, so this runs at startup, never from a hook.
   */
  EnsureIndexes(): Promise<unknown> {
    if (!this.indexes) {
      const collection = this.collection();
      this.indexes = Promise.all([
        collection.createIndex(
          { eventId: 1 },
          { name: "event_id_unique", unique: true },
        ),
        collection.createIndex(
          { status: 1, nextAttemptAt: 1 },
          { name: "status_next_attempt" },
        ),
        collection.createIndex(
          { expiresAt: 1 },
          { name: "expires_ttl", expireAfterSeconds: 0 },
        ),
        collection.createIndex(
          { "destinations.subscriptionId": 1, eventId: -1 },
          { name: "subscription_event" },
        ),
      ]).catch((error) => {
        this.indexes = null;
        throw error;
      });
    }
    return this.indexes;
  }

  /**
   * Inserts a record. With a session in a transaction, the insert commits or
   * rolls back with the business write.
   */
  async Insert(
    record: Omit<
      OutboxRecord,
      "status" | "nextAttemptAt" | "createdAt" | "updatedAt" | "lease"
    >,
    session?: OutboxSession,
  ): Promise<OutboxRecord> {
    const now = this.now();
    const doc: OutboxRecord = {
      ...record,
      status: "pending",
      nextAttemptAt: now,
      lease: null,
      createdAt: now,
      updatedAt: now,
    };
    await this.collection().insertOne(doc, session ? { session } : {});
    return doc;
  }

  /**
   * Leases the next due record for `leaseMs`. A record whose lease expired
   * (its relay crashed) is due again, so another relay takes it over.
   */
  async Claim(owner: string, leaseMs: number): Promise<OutboxRecord | null> {
    const now = this.now();
    const result = await this.collection().findOneAndUpdate(
      {
        status: "pending",
        nextAttemptAt: { $lte: now },
        $or: [{ lease: null }, { "lease.until": { $lte: now } }],
      },
      {
        $set: {
          lease: { owner, until: new Date(now.getTime() + leaseMs) },
          updatedAt: now,
        },
      },
      { sort: { nextAttemptAt: 1 }, returnDocument: "after" },
    );
    return unwrap(result);
  }

  /**
   * Saves the destinations after a delivery round and releases the lease.
   * Returns false when the lease was lost to another relay: its results
   * are then dropped and the other relay delivers again (at least once).
   */
  async Save(
    record: OutboxRecord,
    owner: string,
    destinations: OutboxDestination[],
  ): Promise<boolean> {
    const now = this.now();
    const pending = destinations.filter((d) => d.status === "pending");
    const status = RecordStatusOf(destinations);
    const nextAttemptAt = pending.length
      ? new Date(Math.min(...pending.map((d) => d.nextAttemptAt.getTime())))
      : now;
    const set: Partial<OutboxRecord> = {
      destinations,
      status,
      nextAttemptAt,
      lease: null,
      updatedAt: now,
    };
    if (status === "delivered" || status === "cancelled") {
      set.expiresAt = new Date(
        now.getTime() + this.retentionDays * 24 * 60 * 60 * 1000,
      );
    }
    const result = await this.collection().updateOne(
      { eventId: record.eventId, "lease.owner": owner },
      { $set: set },
    );
    return (result?.matchedCount ?? 0) > 0;
  }

  /**
   * Sends destinations of an event again, from attempt zero, with the same
   * event id: the dead ones, or with `all` every one that isn't cancelled.
   * `subscriptionId` limits it to that subscription's destination.
   */
  async Replay(
    eventId: string,
    options: { all?: boolean; subscriptionId?: string } = {},
  ): Promise<number> {
    const record = await this.collection().findOne({ eventId });
    if (!record) return 0;
    const now = this.now();
    let replayed = 0;
    const destinations = record.destinations.map((d) => {
      const selected =
        (options.all ? d.status !== "cancelled" : d.status === "dead") &&
        (!options.subscriptionId ||
          d.subscriptionId === options.subscriptionId);
      if (!selected) return d;
      replayed++;
      return {
        ...d,
        status: "pending" as const,
        attempts: 0,
        nextAttemptAt: now,
      };
    });
    if (!replayed) return 0;
    await this.collection().updateOne(
      { eventId },
      {
        $set: {
          destinations,
          status: "pending",
          nextAttemptAt: now,
          lease: null,
          updatedAt: now,
        },
        $unset: { expiresAt: "" },
      },
    );
    return replayed;
  }

  /** Replays the dead deliveries of one subscription; returns how many. */
  async ReplayForSubscription(
    subscriptionId: string,
    range: { since?: Date; until?: Date } = {},
  ): Promise<number> {
    const records = await this.Find(
      {
        destinations: { $elemMatch: { subscriptionId, status: "dead" } },
        ...CreatedRange(range),
      },
      1000,
    );
    let count = 0;
    for (const record of records) {
      count += await this.Replay(record.eventId, { subscriptionId });
    }
    return count;
  }

  /**
   * Cancels the pending deliveries of a subscription that was disabled or
   * deleted (ES5). The relay finalises the records on its next round.
   */
  async CancelForSubscription(subscriptionId: string): Promise<number> {
    const collection = this.collection();
    if (!collection.updateMany) return 0;
    const now = this.now();
    const result = await collection.updateMany(
      {
        status: "pending",
        destinations: { $elemMatch: { subscriptionId, status: "pending" } },
      },
      {
        $set: {
          "destinations.$[d].status": "cancelled",
          "destinations.$[d].lastError": "Subscription disabled or deleted",
          nextAttemptAt: now,
          updatedAt: now,
        },
      },
      {
        arrayFilters: [
          { "d.subscriptionId": subscriptionId, "d.status": "pending" },
        ],
      },
    );
    return result?.modifiedCount ?? 0;
  }

  /** One event with all its destinations. */
  Get(eventId: string): Promise<OutboxRecord | null> {
    return this.collection().findOne({ eventId });
  }

  /**
   * Newest first, by event id (ULIDs sort by time); `cursor` is the last
   * event id of the previous page.
   */
  async List(
    filter: {
      subscriptionId?: string;
      status?: string;
      collection?: string;
      since?: Date;
      until?: Date;
      cursor?: string;
    },
    limit: number,
  ): Promise<OutboxRecord[]> {
    const query: Record<string, unknown> = { ...CreatedRange(filter) };
    if (filter.subscriptionId || filter.status) {
      query.destinations = {
        $elemMatch: {
          ...(filter.subscriptionId
            ? { subscriptionId: filter.subscriptionId }
            : {}),
          ...(filter.status ? { status: filter.status } : {}),
        },
      };
    }
    if (filter.collection) {
      query.subject = {
        $regex: `^${filter.collection.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/`,
      };
    }
    if (filter.cursor) {
      query.eventId = { $lt: filter.cursor };
    }
    return this.Find(query, limit);
  }

  private async Find(query: object, limit: number): Promise<OutboxRecord[]> {
    const collection = this.collection();
    if (!collection.find) return [];
    return collection.find(query, { sort: { eventId: -1 }, limit }).toArray();
  }

  /** For monitoring: how many records wait, and how many gave up. */
  async Stats(): Promise<{
    pending: number;
    dead: number;
    oldestPendingAgeSeconds: number;
  }> {
    const collection = this.collection();
    const [pending, dead, oldest] = await Promise.all([
      collection.countDocuments({ status: "pending" }),
      collection.countDocuments({ status: "dead" }),
      collection.findOne(
        { status: "pending" },
        { sort: { createdAt: 1 }, projection: { createdAt: 1 } },
      ),
    ]);
    const age = oldest?.createdAt
      ? Math.max(
          0,
          Math.floor(
            (this.now().getTime() - new Date(oldest.createdAt).getTime()) /
              1000,
          ),
        )
      : 0;
    return { pending, dead, oldestPendingAgeSeconds: age };
  }
}

/**
 * The process-wide outbox. Set at startup (server.ts); while it isn't set
 * (build process, unit tests of other modules), the dispatcher delivers
 * directly as before.
 */
export const Outbox: { store: OutboxStore | null } = { store: null };
