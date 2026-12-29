import { createHmac, randomBytes, timingSafeEqual } from "crypto";

/**
 * Codes of authenticator apps (TOTP, RFC 6238) with what every app
 * understands: SHA-1, 6 digits, 30 seconds.
 */
const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const STEP_MS = 30_000;
/** A clock may be one step early or late. */
const DRIFT = 1;

export const Base32 = (bytes: Buffer): string => {
  let bits = "";
  for (const byte of bytes) {
    bits += byte.toString(2).padStart(8, "0");
  }
  return (bits.match(/.{1,5}/g) || [])
    .map((five) => ALPHABET[parseInt(five.padEnd(5, "0"), 2)])
    .join("");
};

const fromBase32 = (text: string): Buffer => {
  const bits = Array.from(text, (letter) =>
    ALPHABET.indexOf(letter).toString(2).padStart(5, "0"),
  ).join("");
  return Buffer.from(
    (bits.match(/.{8}/g) || []).map((byte) => parseInt(byte, 2)),
  );
};

export const NewTotpSecret = (): string => Base32(randomBytes(20));

export const TotpCode = (secret: string, step: number): string => {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const mac = createHmac("sha1", fromBase32(secret)).update(counter).digest();
  const offset = mac[mac.length - 1] & 0xf;
  const value = (mac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000;
  return String(value).padStart(6, "0");
};

/** The step the code belongs to, or null. A step may be used only once. */
export const TotpStep = (
  secret: string,
  code: string,
  now: Date,
): number | null => {
  if (!/^\d{6}$/.test(code)) {
    return null;
  }
  const current = Math.floor(now.getTime() / STEP_MS);
  let found: number | null = null;
  for (let step = current - DRIFT; step <= current + DRIFT; step += 1) {
    if (timingSafeEqual(Buffer.from(TotpCode(secret, step)), Buffer.from(code)))
      found = step;
  }
  return found;
};

/** What the QR code holds. */
export const TotpAddress = (
  secret: string,
  issuer: string,
  account: string,
): string => {
  const label = `${encodeURIComponent(issuer)}:${encodeURIComponent(account)}`;
  return `otpauth://totp/${label}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;
};
