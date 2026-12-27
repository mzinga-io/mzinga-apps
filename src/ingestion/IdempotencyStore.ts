import { createHash } from "crypto";
import type { Payload } from "mzinga";

/**
 * `Idempotency-Key` support for the ingestion API.
 *
 * Stored in a plain MongoDB collection (not a Mzinga collection, so it adds no
 * API, GraphQL type or backoffice screen). Entries expire through a TTL index.
 * A request that is still running blocks a second one with the same key; an
 * entry left `pending` by a crashed instance can be taken over after
 * PENDING_TIMEOUT_MS.
 */
export const IDEMPOTENCY_COLLECTION = "mzinga_idempotency_keys";
export const DEFAULT_TTL_HOURS = 24;
export const PENDING_TIMEOUT_MS = 10 * 60 * 1000;

const KEY_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;

export const IsValidIdempotencyKey = (value: unknown): value is string =>
  typeof value === "string" && KEY_PATTERN.test(value);

export const RequestHash = (value: unknown): string =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");

export type StoredResponse = { status: number; body: unknown };

export type ClaimResult =
  | { kind: "new" }
  | { kind: "replay"; response: StoredResponse }
  | { kind: "conflict"; reason: "in-progress" | "different-request" };

type Entry = {
  scope: string;
  key: string;
  requestHash: string;
  status: "pending" | "done";
  response?: StoredResponse;
  createdAt: Date;
  expiresAt: Date;
};

/** The subset of the MongoDB driver collection used here. */
export type IdempotencyCollection = {
  createIndex(keys: object, options: object): Promise<unknown>;
  insertOne(doc: Entry): Promise<unknown>;
  findOne(filter: object): Promise<Entry | null>;
  updateOne(
    filter: object,
    update: object,
  ): Promise<{ matchedCount?: number; modifiedCount?: number }>;
  deleteOne(filter: object): Promise<unknown>;
};

const isDuplicateKeyError = (error: unknown) =>
  (error as { code?: number })?.code === 11000;

export class IdempotencyStore {
  private indexes: Promise<unknown> | null = null;

  constructor(
    private readonly collection: () => IdempotencyCollection,
    private readonly ttlHours: number = DEFAULT_TTL_HOURS,
    private readonly now: () => Date = () => new Date(),
  ) {}

  private ensureIndexes(): Promise<unknown> {
    if (!this.indexes) {
      const collection = this.collection();
      this.indexes = Promise.all([
        collection.createIndex(
          { scope: 1, key: 1 },
          { unique: true, name: "scope_key_unique" },
        ),
        collection.createIndex(
          { expiresAt: 1 },
          { expireAfterSeconds: 0, name: "expires_ttl" },
        ),
      ]).catch((error) => {
        this.indexes = null;
        throw error;
      });
    }
    return this.indexes;
  }

  async Claim(
    scope: string,
    key: string,
    requestHash: string,
  ): Promise<ClaimResult> {
    await this.ensureIndexes();
    const collection = this.collection();
    const now = this.now();
    const entry: Entry = {
      scope,
      key,
      requestHash,
      status: "pending",
      createdAt: now,
      expiresAt: new Date(now.getTime() + this.ttlHours * 3600 * 1000),
    };
    try {
      await collection.insertOne(entry);
      return { kind: "new" };
    } catch (error) {
      if (!isDuplicateKeyError(error)) {
        throw error;
      }
    }
    const existing = await collection.findOne({ scope, key });
    if (!existing) {
      // Expired between the insert and the read: try once more.
      return this.Claim(scope, key, requestHash);
    }
    if (existing.requestHash !== requestHash) {
      return { kind: "conflict", reason: "different-request" };
    }
    if (existing.status === "done" && existing.response) {
      return { kind: "replay", response: existing.response };
    }
    const abandonedBefore = new Date(now.getTime() - PENDING_TIMEOUT_MS);
    if (existing.createdAt < abandonedBefore) {
      const takeover = await collection.updateOne(
        { scope, key, status: "pending", createdAt: existing.createdAt },
        { $set: { createdAt: now, expiresAt: entry.expiresAt } },
      );
      if (takeover.matchedCount === 1) {
        return { kind: "new" };
      }
    }
    return { kind: "conflict", reason: "in-progress" };
  }

  async Complete(
    scope: string,
    key: string,
    response: StoredResponse,
  ): Promise<void> {
    await this.collection().updateOne(
      { scope, key },
      { $set: { status: "done", response } },
    );
  }

  /** Frees the key after an unexpected failure, so the client can retry. */
  async Release(scope: string, key: string): Promise<void> {
    await this.collection().deleteOne({ scope, key, status: "pending" });
  }
}

let shared: IdempotencyStore | null = null;

/** The store in Mzinga's own database, one per process. */
export const GetIdempotencyStore = (
  payload: Payload,
  env: Record<string, unknown> = process.env,
): IdempotencyStore => {
  if (!shared) {
    const ttl = Number(env.INGESTION_IDEMPOTENCY_TTL_HOURS);
    shared = new IdempotencyStore(
      () =>
        (
          payload.db as unknown as {
            connection: {
              db: { collection: (name: string) => IdempotencyCollection };
            };
          }
        ).connection.db.collection(IDEMPOTENCY_COLLECTION),
      Number.isFinite(ttl) && ttl > 0 ? ttl : DEFAULT_TTL_HOURS,
    );
  }
  return shared;
};
