import crypto from "crypto";
import { MZingaLogger } from "./MZingaLogger";

export const API_CLIENTS_SLUG = "api-clients";
export const API_CLIENT_STRATEGY = "key";
/** `${slug}-${strategy name}`, as core names custom strategies. */
export const API_CLIENT_STRATEGY_ID = `${API_CLIENTS_SLUG}-${API_CLIENT_STRATEGY}`;
/** Set on API clients authenticated by an OIDC service-account token (AK5). */
export const API_CLIENT_OIDC_STRATEGY = `${API_CLIENTS_SLUG}-oidc`;
export const API_CLIENT_HEADER_PREFIX = `${API_CLIENTS_SLUG} API-Key `;
export const API_CLIENT_KEY_PREFIX = "mzk_";

/** Longest grace period for the previous key after a rotation. */
export const MAX_GRACE_HOURS = 24 * 7;
export const DEFAULT_GRACE_HOURS = 24;
/** `lastUsedAt` is written at most this often per client. */
const LAST_USED_RESOLUTION_MS = 60_000;

/** Set on writes made by the key endpoints, which may change the key fields. */
export const KEY_WRITE_CONTEXT = "apiClientKeyWrite";

export type ApiClientDoc = {
  id: string;
  name?: string;
  roles?: string[];
  enabled?: boolean;
  expiresAt?: string | null;
  keyIndex?: string | null;
  previousKeyIndex?: string | null;
  previousKeyValidUntil?: string | null;
  lastUsedAt?: string | null;
  [key: string]: unknown;
};

export const ApiClientKeys = {
  /** A new random key: `mzk_` + 43 base64url characters (256 bits). */
  Generate(): string {
    return (
      API_CLIENT_KEY_PREFIX + crypto.randomBytes(32).toString("base64url")
    );
  },

  /** Lookup index stored instead of the key (HMAC-SHA256 with the Mzinga secret). */
  Index(key: string, secret: string): string {
    return crypto.createHmac("sha256", secret).update(key).digest("hex");
  },

  /**
   * What the backoffice shows to identify a key: `mzk_` and 6 characters, or
   * the first 4 characters of a key migrated from a user.
   */
  Prefix(key: string): string {
    return key.startsWith(API_CLIENT_KEY_PREFIX)
      ? key.slice(0, API_CLIENT_KEY_PREFIX.length + 6)
      : `${key.slice(0, 4)}…`;
  },

  /** Hours of grace for the previous key, clamped to 0..MAX_GRACE_HOURS. */
  GraceHours(value: unknown): number {
    const hours = value === undefined || value === null || value === ""
      ? DEFAULT_GRACE_HOURS
      : Number(value);
    if (!Number.isFinite(hours) || hours < 0) {
      return 0;
    }
    return Math.min(Math.floor(hours), MAX_GRACE_HOURS);
  },

  /**
   * The data that replaces a client's key. The previous key stays valid for
   * `graceHours` when there was one.
   */
  RotationData(
    current: ApiClientDoc,
    key: string,
    secret: string,
    graceHours: number,
    now = new Date(),
  ) {
    const keepPrevious = Boolean(current.keyIndex) && graceHours > 0;
    return {
      keyIndex: ApiClientKeys.Index(key, secret),
      keyPrefix: ApiClientKeys.Prefix(key),
      keyCreatedAt: now.toISOString(),
      previousKeyIndex: keepPrevious ? current.keyIndex : null,
      previousKeyValidUntil: keepPrevious
        ? new Date(now.getTime() + graceHours * 3_600_000).toISOString()
        : null,
    };
  },

  /** Why a client can't authenticate now, or undefined if it can. */
  Refusal(doc: ApiClientDoc, now = new Date()): string | undefined {
    if (doc.enabled === false) {
      return "disabled";
    }
    if (doc.expiresAt && new Date(doc.expiresAt).getTime() <= now.getTime()) {
      return "expired";
    }
    return undefined;
  },

  /** Finds the enabled, unexpired client that owns `key`. */
  async Resolve(
    payload: any,
    key: string,
    now = new Date(),
  ): Promise<ApiClientDoc | undefined> {
    // Keys migrated from users (scripts/migrateUserApiKeys) have no `mzk_`
    // prefix, so any non-trivial value is looked up.
    if (!key || key.length < 16) {
      return undefined;
    }
    const index = ApiClientKeys.Index(key, payload.secret);
    const result = await payload.find({
      collection: API_CLIENTS_SLUG,
      depth: 0,
      limit: 1,
      overrideAccess: true,
      showHiddenFields: true,
      where: {
        or: [
          { keyIndex: { equals: index } },
          {
            and: [
              { previousKeyIndex: { equals: index } },
              { previousKeyValidUntil: { greater_than: now.toISOString() } },
            ],
          },
        ],
      },
    });
    const doc: ApiClientDoc | undefined = result?.docs?.[0];
    if (!doc) {
      return undefined;
    }
    const refusal = ApiClientKeys.Refusal(doc, now);
    if (refusal) {
      MZingaLogger.Instance?.warn(
        `[API-CLIENTS] Refused key of API client ${doc.id}: ${refusal}`,
      );
      return undefined;
    }
    ApiClientKeys.TouchLastUsed(payload, doc, now);
    return doc;
  },

  /**
   * Finds the enabled, unexpired client linked to an OIDC service account
   * (AK5): the token's issuer (`iss`) and subject (`sub`) must both match.
   */
  async ResolveServiceAccount(
    payload: any,
    issuer: unknown,
    subject: unknown,
    now = new Date(),
  ): Promise<ApiClientDoc | undefined> {
    if (
      typeof issuer !== "string" ||
      typeof subject !== "string" ||
      !issuer ||
      !subject
    ) {
      return undefined;
    }
    const result = await payload.find({
      collection: API_CLIENTS_SLUG,
      depth: 0,
      limit: 2,
      overrideAccess: true,
      where: {
        and: [
          { oidcIssuer: { equals: ApiClientKeys.NormalizeIssuer(issuer) } },
          { oidcSubject: { equals: subject } },
        ],
      },
    });
    const docs: ApiClientDoc[] = result?.docs || [];
    if (docs.length !== 1) {
      if (docs.length > 1) {
        MZingaLogger.Instance?.warn(
          `[API-CLIENTS] Service account ${subject} is linked to more than one API client: refused`,
        );
      }
      return undefined;
    }
    const doc = docs[0];
    const refusal = ApiClientKeys.Refusal(doc, now);
    if (refusal) {
      MZingaLogger.Instance?.warn(
        `[API-CLIENTS] Refused service account token of API client ${doc.id}: ${refusal}`,
      );
      return undefined;
    }
    ApiClientKeys.TouchLastUsed(payload, doc, now);
    return doc;
  },

  /** Issuer URLs are compared without a trailing slash. */
  NormalizeIssuer(issuer: string): string {
    return issuer.trim().replace(/\/+$/, "");
  },

  /**
   * Records when the client was last used, at most once a minute, straight
   * through the database adapter: no hooks, webhooks or versions.
   */
  TouchLastUsed(payload: any, doc: ApiClientDoc, now = new Date()): void {
    const last = doc.lastUsedAt ? new Date(doc.lastUsedAt).getTime() : 0;
    if (now.getTime() - last < LAST_USED_RESOLUTION_MS) {
      return;
    }
    Promise.resolve(
      payload.db?.updateOne?.({
        collection: API_CLIENTS_SLUG,
        id: doc.id,
        data: { lastUsedAt: now.toISOString() },
      }),
    ).catch((error) =>
      MZingaLogger.Instance?.warn(
        `[API-CLIENTS] Could not record last use of ${doc.id}: ${error}`,
      ),
    );
  },
};

/**
 * Passport strategy for `Authorization: api-clients API-Key <key>`. Any other
 * request is passed on to the next strategy, as is an unknown, disabled or
 * expired key (the request then continues as anonymous, like core's API keys).
 */
export class ApiClientKeyStrategy {
  name = API_CLIENT_STRATEGY_ID;
  // Set by passport on each authentication attempt.
  success: (user: unknown) => void;
  fail: () => void;

  constructor(private readonly payload: any) {}

  authenticate(req: any): void {
    const header = req?.headers?.authorization;
    if (typeof header !== "string" || !header.startsWith(API_CLIENT_HEADER_PREFIX)) {
      this.fail();
      return;
    }
    const key = header.slice(API_CLIENT_HEADER_PREFIX.length).trim();
    ApiClientKeys.Resolve(this.payload, key)
      .then((doc) => {
        if (!doc) {
          this.fail();
          return;
        }
        // The key hashes never travel with the request.
        const client = { ...doc };
        delete client.keyIndex;
        delete client.previousKeyIndex;
        this.success({
          ...client,
          collection: API_CLIENTS_SLUG,
          _strategy: API_CLIENT_STRATEGY_ID,
        });
      })
      .catch((error) => {
        MZingaLogger.Instance?.error(
          `[API-CLIENTS] Key check failed: ${error?.message || error}`,
        );
        this.fail();
      });
  }
}
