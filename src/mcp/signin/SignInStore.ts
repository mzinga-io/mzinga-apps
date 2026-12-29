import { createHash, randomBytes } from "crypto";
import type { Payload } from "mzinga";
import type { McpLevel } from "../McpSettings";

/**
 * What a sign-in needs for a while: the question to the person, the code, and
 * the tokens. Only hashes of them are stored, in a plain MongoDB collection
 * without API, GraphQL type or backoffice screen. Entries expire.
 */
export const SIGN_IN_COLLECTION = "mzinga_mcp_sign_in";
/** In front of every token, so that Mzinga knows them at once. */
export const TOKEN_PREFIX = "mzmcp_";

const MINUTE = 60_000;
export const LIFETIME_MS = {
  request: 15 * MINUTE,
  code: MINUTE,
  access: 60 * MINUTE,
  /** Each renewal starts it again: an assistant nobody uses loses its access. */
  refresh: 30 * 24 * 60 * MINUTE,
} as const;
export type SecretKind = keyof typeof LIFETIME_MS;

export type SignInRequest = {
  clientId: string;
  redirectUri: string;
  challenge: string;
  state?: string;
};
export type SignInCode = SignInRequest & {
  user: string;
  name: string;
  level: McpLevel;
  accountMark: string;
};
/** `assistant`: the ID of the connection the token belongs to. */
export type SignInToken = { assistant: string; clientId: string };

type Entry = {
  _id: string;
  kind: SecretKind;
  data: any;
  expiresAt: Date;
  usedAt?: Date;
  /** The connection that a used code gave. */
  assistant?: string;
};

export type SignInCollection = {
  createIndex(keys: object, options: object): Promise<unknown>;
  insertOne(doc: Entry): Promise<unknown>;
  findOne(filter: object): Promise<Entry | null>;
  updateOne(filter: object, update: object): Promise<unknown>;
  findOneAndUpdate(filter: object, update: object): Promise<any>;
  findOneAndDelete(filter: object): Promise<any>;
  deleteMany(filter: object): Promise<unknown>;
};

const hash = (secret: string) =>
  createHash("sha256").update(secret).digest("hex");
/** Older drivers wrap the document. */
const entryOf = (result: any): Entry | null =>
  result && "value" in result && "ok" in result ? result.value : result;

export type Used<T> =
  | { state: "ok"; data: T }
  /** Somebody uses it a second time: it may have been stolen. */
  | { state: "again"; data: T; usedAt: Date; assistant?: string }
  | { state: "unknown" };

export class SignInStore {
  private indexes: Promise<unknown> | null = null;

  constructor(
    private readonly collection: () => SignInCollection,
    private readonly now: () => Date = () => new Date(),
  ) {}

  private ready(): Promise<unknown> {
    if (!this.indexes) {
      this.indexes = Promise.all([
        this.collection().createIndex(
          { expiresAt: 1 },
          { expireAfterSeconds: 0, name: "expires_ttl" },
        ),
        this.collection().createIndex(
          { "data.assistant": 1 },
          { name: "assistant", sparse: true },
        ),
      ]).catch((error) => {
        this.indexes = null;
        throw error;
      });
    }
    return this.indexes;
  }

  private filter(kind: SecretKind, secret: string) {
    return {
      _id: hash(secret),
      kind,
      // MongoDB removes expired entries only once a minute.
      expiresAt: { $gt: this.now() },
    };
  }

  /** Stores it, and gives the only copy of its secret. */
  async Add(
    kind: SecretKind,
    data: SignInRequest | SignInCode | SignInToken,
  ): Promise<string> {
    await this.ready();
    const secret = `${kind === "request" ? "" : TOKEN_PREFIX}${randomBytes(32).toString("base64url")}`;
    await this.collection().insertOne({
      _id: hash(secret),
      kind,
      data,
      expiresAt: new Date(this.now().getTime() + LIFETIME_MS[kind]),
    });
    return secret;
  }

  async Get<T>(kind: SecretKind, secret: string): Promise<T | null> {
    const entry = await this.collection().findOne(this.filter(kind, secret));
    return entry ? (entry.data as T) : null;
  }

  /** Gives it once, whatever happens at the same time. */
  async Take<T>(kind: SecretKind, secret: string): Promise<T | null> {
    const entry = entryOf(
      await this.collection().findOneAndDelete(this.filter(kind, secret)),
    );
    return entry ? (entry.data as T) : null;
  }

  /** As Take, but it remembers the use, to notice a second one. */
  async Use<T>(kind: SecretKind, secret: string): Promise<Used<T>> {
    const filter = this.filter(kind, secret);
    const entry = entryOf(
      await this.collection().findOneAndUpdate(
        { ...filter, usedAt: { $exists: false } },
        { $set: { usedAt: this.now() } },
      ),
    );
    if (entry) {
      return { state: "ok", data: entry.data };
    }
    const used = await this.collection().findOne(filter);
    return used
      ? {
          state: "again",
          data: used.data,
          usedAt: used.usedAt as Date,
          assistant: used.assistant,
        }
      : { state: "unknown" };
  }

  /** Remembers which connection a code gave. It outlives the code a little. */
  async Remember(code: string, assistant: string): Promise<void> {
    await this.collection().updateOne(
      { _id: hash(code), kind: "code" },
      {
        $set: {
          assistant,
          expiresAt: new Date(this.now().getTime() + 10 * MINUTE),
        },
      },
    );
  }

  /** Every token of a connection. */
  async Forget(assistant: string): Promise<void> {
    await this.collection().deleteMany({ "data.assistant": assistant });
  }
}

let shared: SignInStore | null = null;

/** The store in Mzinga's own database, one per process. */
export const GetSignInStore = (payload: Payload): SignInStore => {
  shared =
    shared ||
    new SignInStore(() =>
      (payload.db as any).connection.db.collection(SIGN_IN_COLLECTION),
    );
  return shared;
};
