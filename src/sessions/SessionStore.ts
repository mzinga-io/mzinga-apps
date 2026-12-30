import { createHash, randomUUID } from "crypto";
import type { Payload } from "mzinga";
import type { SessionMethod, SessionStep } from "./SessionModel";

/**
 * A plain MongoDB collection without API, GraphQL type or backoffice screen.
 * Tokens are there as hashes only. A session keeps the hash of each of its
 * tokens until that token is over, also after somebody ended the session: a
 * token that isn't known is taken for a new session.
 */
export const SESSION_COLLECTION = "mzinga_user_sessions";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const SEEN_RESOLUTION_MS = MINUTE;
/** For tokens of a provider that don't say when they end. */
const UNKNOWN_END_MS = 400 * DAY;
export const SESSIONS_PER_PAGE = 50;
const EVERYBODY = "*";
const DUPLICATE = 11000;

export type SessionToken = {
  hash: string;
  /** Missing for tokens that Mzinga can't read. */
  issuedAt?: Date;
  until?: Date;
};
export type SessionRecord = {
  _id: string;
  user: string;
  method: SessionMethod;
  step?: SessionStep;
  startedAt: Date;
  seenAt: Date;
  ip?: string;
  lastIp?: string;
  agent?: string;
  /** MongoDB removes it then: every token of it is over. */
  expiresAt: Date;
  /** False when the end isn't known. */
  hasEnd: boolean;
  tokens: { hash: string; until: Date }[];
  endedAt?: Date;
};
/** Tokens from before this moment, that belong to no session, are refused. */
type Cutoff = { _id: string; before: Date; expiresAt: Date };

export type NewSession = {
  user: string;
  token: SessionToken;
  method: SessionMethod;
  step?: SessionStep;
  ip?: string;
  agent?: string;
};

type Cursor = {
  sort(keys: object): Cursor;
  skip(count: number): Cursor;
  limit(count: number): Cursor;
  toArray(): Promise<any[]>;
};
export type SessionCollection = {
  createIndex(keys: object, options: object): Promise<unknown>;
  insertOne(doc: SessionRecord): Promise<unknown>;
  findOne(filter: object, options?: object): Promise<any>;
  find(filter: object, options?: object): Cursor;
  countDocuments(filter: object): Promise<number>;
  updateOne(
    filter: object,
    update: object,
    options?: object,
  ): Promise<{ modifiedCount?: number }>;
  updateMany(
    filter: object,
    update: object,
  ): Promise<{ modifiedCount?: number }>;
  deleteMany(filter: object): Promise<unknown>;
};

/** Another server only when the primary is away: a login is used at once. */
const NOW = { readPreference: "primaryPreferred" };

const secondsOf = (value: unknown): Date | undefined =>
  typeof value === "number" && Number.isFinite(value)
    ? new Date(value * 1000)
    : undefined;

/** Its signature was checked already; only the dates are read here. */
export const ReadToken = (token: string): SessionToken => {
  let claims: any = {};
  try {
    claims =
      JSON.parse(
        Buffer.from(token.split(".")[1] || "", "base64url").toString("utf8"),
      ) || {};
  } catch {
    // Not a JWT: some providers have tokens without content.
  }
  return {
    hash: createHash("sha256").update(token).digest("hex"),
    issuedAt: secondsOf(claims.iat),
    until: secondsOf(claims.exp),
  };
};

export class SessionStore {
  private indexes: Promise<unknown> | null = null;

  constructor(
    private readonly collection: () => SessionCollection,
    private readonly now: () => Date = () => new Date(),
  ) {}

  private in(ms: number): Date {
    return new Date(this.now().getTime() + ms);
  }

  private ready(): Promise<unknown> {
    if (!this.indexes) {
      const collection = this.collection();
      this.indexes = Promise.all([
        collection.createIndex(
          { expiresAt: 1 },
          { expireAfterSeconds: 0, name: "expires_ttl" },
        ),
        // Two requests with a new token at once make one session.
        collection.createIndex(
          { "tokens.hash": 1 },
          {
            name: "token",
            unique: true,
            partialFilterExpression: { "tokens.hash": { $exists: true } },
          },
        ),
        collection.createIndex({ user: 1, seenAt: -1 }, { name: "user" }),
      ]).catch((error) => {
        this.indexes = null;
        throw error;
      });
    }
    return this.indexes;
  }

  Find(hash: string): Promise<SessionRecord | null> {
    return this.collection().findOne({ "tokens.hash": hash }, NOW);
  }

  /** A new session, or the one that has the token already. */
  async Open(session: NewSession): Promise<SessionRecord> {
    await this.ready();
    const { token, user, method, step, ip, agent } = session;
    const until = token.until || this.in(UNKNOWN_END_MS);
    const now = this.now();
    const record: SessionRecord = {
      _id: randomUUID(),
      user,
      method,
      ...(step ? { step } : {}),
      startedAt: now,
      seenAt: now,
      ...(ip ? { ip } : {}),
      ...(agent ? { agent: agent.slice(0, 400) } : {}),
      expiresAt: until,
      hasEnd: Boolean(token.until),
      tokens: [{ hash: token.hash, until }],
    };
    try {
      await this.collection().insertOne(record);
      return record;
    } catch (error) {
      const known =
        (error as any)?.code === DUPLICATE && (await this.Find(token.hash));
      if (!known) {
        throw error;
      }
      return known;
    }
  }

  /**
   * The session of a token. One that isn't known, for example from before an
   * upgrade, gets a session now, unless all were ended after it was made.
   */
  async Of(session: NewSession): Promise<SessionRecord | null> {
    const known = await this.Find(session.token.hash);
    if (known) {
      return known.endedAt || known.user !== session.user ? null : known;
    }
    const { issuedAt } = session.token;
    if (issuedAt) {
      const cutoff: Cutoff | null = await this.collection().findOne(
        {
          _id: { $in: [session.user, EVERYBODY].map(cutoffId) },
          before: { $gt: issuedAt },
        },
        NOW,
      );
      if (cutoff) {
        return null;
      }
    }
    const opened = await this.Open(session);
    return opened.endedAt ? null : opened;
  }

  /** A renewed login stays the same session, also when it was ended just now. */
  async Renew(old: string, token: SessionToken): Promise<boolean> {
    const until = token.until || this.in(UNKNOWN_END_MS);
    if (old === token.hash) {
      return true;
    }
    try {
      const { modifiedCount } = await this.collection().updateOne(
        { "tokens.hash": old },
        {
          $push: { tokens: { hash: token.hash, until } },
          $max: { expiresAt: until },
        },
      );
      if (!modifiedCount) {
        return false;
      }
    } catch (error) {
      // Two renewals in the same second give the same token.
      if ((error as any)?.code !== DUPLICATE) {
        throw error;
      }
    }
    await this.collection().updateOne(
      { "tokens.hash": token.hash },
      { $pull: { tokens: { until: { $lte: this.now() } } } },
    );
    return true;
  }

  /** At most once a minute. */
  async Seen(session: SessionRecord, ip?: string): Promise<void> {
    if (
      this.now().getTime() - new Date(session.seenAt).getTime() <
      SEEN_RESOLUTION_MS
    ) {
      return;
    }
    await this.collection().updateOne(
      { _id: session._id },
      {
        $set: {
          seenAt: this.now(),
          ...(ip ? { lastIp: ip } : {}),
          ...(session.hasEnd ? {} : { expiresAt: this.in(UNKNOWN_END_MS) }),
        },
      },
    );
  }

  private open(user?: string) {
    return {
      user: user ?? { $exists: true },
      endedAt: { $exists: false },
      expiresAt: { $gt: this.now() },
    };
  }

  async List(
    user: string | undefined,
    page: number,
  ): Promise<{ sessions: SessionRecord[]; total: number }> {
    const filter = this.open(user);
    const [sessions, total] = await Promise.all([
      this.collection()
        .find(filter, NOW)
        .sort({ seenAt: -1, _id: 1 })
        .skip((page - 1) * SESSIONS_PER_PAGE)
        .limit(SESSIONS_PER_PAGE)
        .toArray(),
      this.collection().countDocuments(filter),
    ]);
    return { sessions, total };
  }

  /** Whose it was, or nothing when there is no such session (of `user`). */
  async End(id: string, user?: string): Promise<string | null> {
    const filter = { ...this.open(user), _id: id };
    const session = await this.collection().findOne(filter, NOW);
    if (!session) {
      return null;
    }
    const { modifiedCount } = await this.collection().updateOne(filter, {
      $set: { endedAt: this.now() },
    });
    return modifiedCount ? session.user : null;
  }

  /** Every session of a person, or without `user` of everybody. */
  async EndAll(user: string | undefined, except?: string): Promise<number> {
    const now = this.now();
    // First: a token that has no session yet can't start one afterwards.
    await this.collection().updateOne(
      { _id: cutoffId(user ?? EVERYBODY) },
      { $set: { before: now, expiresAt: this.in(UNKNOWN_END_MS) } },
      { upsert: true },
    );
    const { modifiedCount } = await this.collection().updateMany(
      { ...this.open(user), ...(except ? { _id: { $ne: except } } : {}) },
      { $set: { endedAt: now } },
    );
    return modifiedCount || 0;
  }

  /** Nothing is left of a deleted person. */
  async Forget(user: string): Promise<void> {
    await this.collection().deleteMany({ user });
  }
}

const cutoffId = (user: string) => `before:${user}`;

let shared: SessionStore | null = null;

/** The store in Mzinga's own database, one per process. */
export const GetSessionStore = (payload: Payload): SessionStore => {
  shared =
    shared ||
    new SessionStore(() =>
      (payload.db as any).connection.db.collection(SESSION_COLLECTION),
    );
  return shared;
};
