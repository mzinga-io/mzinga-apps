import { createHmac, timingSafeEqual } from "crypto";

/** How long a preview can be applied. */
export const PREVIEW_MS = 15 * 60_000;

/** JSON with sorted keys: a client may send the same object in another order. */
const canonical = (value: unknown): string =>
  JSON.stringify(value, (_key, item) =>
    item && typeof item === "object" && !Array.isArray(item)
      ? Object.fromEntries(
          Object.entries(item).sort(([a], [b]) => (a < b ? -1 : 1)),
        )
      : item,
  );

const sign = (secret: string, expires: string, content: unknown): string => {
  if (!secret) {
    throw new Error("No secret to sign previews with");
  }
  return createHmac("sha256", secret)
    .update(`mzinga-mcp-preview\n${expires}\n${canonical(content)}`)
    .digest("base64url");
};

/**
 * Proof that a change was previewed: signed over the caller, the change, and
 * the state it was previewed on. Nothing is stored, so any pod can check it.
 */
export const MakePreviewCode = (
  secret: string,
  content: unknown,
  now = Date.now(),
): string => {
  const expires = (now + PREVIEW_MS).toString(36);
  return `${expires}.${sign(secret, expires, content)}`;
};

export const IsPreviewCode = (
  secret: string,
  code: string,
  content: unknown,
  now = Date.now(),
): boolean => {
  const [expires, signature, ...rest] = String(code).split(".");
  if (!signature || rest.length || !(parseInt(expires, 36) > now)) {
    return false;
  }
  const given = Buffer.from(signature);
  const expected = Buffer.from(sign(secret, expires, content));
  return given.length === expected.length && timingSafeEqual(given, expected);
};
