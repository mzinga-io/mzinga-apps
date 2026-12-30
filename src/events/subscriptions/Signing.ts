import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
} from "crypto";
import type { StoredSecret } from "./SubscriptionModel";

/**
 * Webhook signing (decisions ES2, ES3).
 *
 * - Signatures follow Standard Webhooks: `webhook-id`, `webhook-timestamp`
 *   and `webhook-signature: v1,<base64 HMAC-SHA256 of "<id>.<timestamp>.<body>">`,
 *   several space-separated signatures during a rotation.
 * - Secrets look like `whsec_<base64>`. Mzinga generates them, shows them
 *   once and stores them encrypted with AES-256-GCM. The key comes from
 *   `MZINGA_SECRETS_KEY`: `<base64 32 bytes>` or `<id>:<base64>[,<id>:<base64>...]`
 *   (the first encrypts, all decrypt, so the key can be rotated). Without
 *   it, a key derived from PAYLOAD_SECRET is used (id `payload`), which goes
 *   on decrypting after it is set.
 */
export const SECRET_PREFIX = "whsec_";
const SECRET_BYTES = 32;

export type SecretKey = { id: string; key: Buffer };

const KeyFrom = (value: string): Buffer => {
  const decoded = Buffer.from(value, "base64");
  return decoded.length === 32
    ? decoded
    : createHash("sha256").update(value, "utf8").digest();
};

/**
 * The configured keys, current first. The one derived from PAYLOAD_SECRET
 * comes last: with MZINGA_SECRETS_KEY it only reads what was stored before
 * that was set.
 */
export const SecretKeys = (env: Record<string, unknown>): SecretKey[] => {
  const configured = String(env.MZINGA_SECRETS_KEY ?? "")
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part, index) => {
      const separator = part.indexOf(":");
      return separator > 0
        ? {
            id: part.slice(0, separator),
            key: KeyFrom(part.slice(separator + 1)),
          }
        : { id: `k${index + 1}`, key: KeyFrom(part) };
    });
  const secret = String(env.PAYLOAD_SECRET ?? "");
  return secret
    ? [
        ...configured,
        {
          id: "payload",
          key: createHash("sha256")
            .update(`mzinga-secrets:${secret}`, "utf8")
            .digest(),
        },
      ]
    : configured;
};

export const GenerateSigningSecret = (): string =>
  `${SECRET_PREFIX}${randomBytes(SECRET_BYTES).toString("base64")}`;

export const Encrypt = (
  plaintext: string,
  keys: SecretKey[],
): Pick<StoredSecret, "keyId" | "iv" | "ciphertext" | "tag"> => {
  const [current] = keys;
  if (!current) {
    throw new Error("No encryption key: set MZINGA_SECRETS_KEY");
  }
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", current.key, iv);
  const ciphertext = Buffer.concat([
    cipher.update(plaintext, "utf8"),
    cipher.final(),
  ]);
  return {
    keyId: current.id,
    iv: iv.toString("base64"),
    ciphertext: ciphertext.toString("base64"),
    tag: cipher.getAuthTag().toString("base64"),
  };
};

export const Decrypt = (
  stored: Pick<StoredSecret, "keyId" | "iv" | "ciphertext" | "tag">,
  keys: SecretKey[],
): string => {
  const key = keys.find((k) => k.id === stored.keyId);
  if (!key) {
    throw new Error(`Encryption key "${stored.keyId}" is not configured`);
  }
  const decipher = createDecipheriv(
    "aes-256-gcm",
    key.key,
    Buffer.from(stored.iv, "base64"),
  );
  decipher.setAuthTag(Buffer.from(stored.tag, "base64"));
  return Buffer.concat([
    decipher.update(Buffer.from(stored.ciphertext, "base64")),
    decipher.final(),
  ]).toString("utf8");
};

/** Secrets that still sign at `now`, newest version first. */
export const ActiveSecrets = (
  secrets: StoredSecret[] | null | undefined,
  now: Date,
): StoredSecret[] =>
  (secrets || [])
    .filter((s) => !s.expiresAt || Date.parse(s.expiresAt) > now.getTime())
    .sort((a, b) => b.version - a.version);

/**
 * A new secret, encrypted, with the previous one kept for `graceSeconds`
 * (0 drops it now). Older secrets are removed.
 */
export const RotateSecrets = (
  current: StoredSecret[] | null | undefined,
  version: number,
  keys: SecretKey[],
  now: Date,
  graceSeconds: number,
): { secret: string; secrets: StoredSecret[] } => {
  const secret = GenerateSigningSecret();
  const next: StoredSecret = {
    version,
    ...Encrypt(secret, keys),
    createdAt: now.toISOString(),
    expiresAt: null,
  };
  const [previous] = ActiveSecrets(current, now);
  const kept =
    previous && graceSeconds > 0
      ? [
          {
            ...previous,
            expiresAt: new Date(
              now.getTime() + graceSeconds * 1000,
            ).toISOString(),
          },
        ]
      : [];
  return { secret, secrets: [next, ...kept] };
};

const KeyBytes = (secret: string): Buffer =>
  secret.startsWith(SECRET_PREFIX)
    ? Buffer.from(secret.slice(SECRET_PREFIX.length), "base64")
    : Buffer.from(secret, "utf8");

/** The `webhook-signature` header value for one or more secrets. */
export const SignatureHeader = (
  secrets: string[],
  id: string,
  timestamp: number,
  body: string,
): string =>
  secrets
    .map(
      (secret) =>
        `v1,${createHmac("sha256", KeyBytes(secret))
          .update(`${id}.${timestamp}.${body}`, "utf8")
          .digest("base64")}`,
    )
    .join(" ");

/** Standard Webhooks headers for a delivery. */
export const SignedHeaders = (
  secrets: string[],
  id: string,
  body: string,
  now: Date,
): Record<string, string> => {
  const timestamp = Math.floor(now.getTime() / 1000);
  return {
    "webhook-id": id,
    "webhook-timestamp": String(timestamp),
    "webhook-signature": SignatureHeader(secrets, id, timestamp, body),
  };
};
