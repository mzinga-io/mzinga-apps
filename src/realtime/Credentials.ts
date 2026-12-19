import { createHash } from "crypto";

/** Who a socket reads as: the headers sent with every in-process read, and a key to group sockets. */
export type Audience = {
  /** `anonymous`, or a hash of the credential (never the credential itself). */
  key: string;
  headers: Record<string, string>;
  anonymous: boolean;
};

export const ANONYMOUS: Audience = Object.freeze({
  key: "anonymous",
  headers: Object.freeze({}) as Record<string, string>,
  anonymous: true,
});

type Handshake = {
  auth?: Record<string, unknown>;
  headers?: Record<string, string | string[] | undefined>;
};

const header = (handshake: Handshake, name: string): string | undefined => {
  const value = handshake.headers?.[name];
  return Array.isArray(value) ? value[0] : value || undefined;
};

const hash = (value: string): string =>
  createHash("sha256").update(value).digest("hex").slice(0, 32);

export const Credentials = {
  /**
   * The credential of a handshake, in this order:
   * 1. `auth.token` (`io(url, { auth: { token: "JWT …" } })`): Mzinga token, `Bearer` OIDC token,
   *    or `<collection> API-Key <key>`;
   * 2. the `Authorization` header (server-side clients);
   * 3. the cookies, only when the handshake's `Origin` is in `allowedOrigins`.
   * Nothing usable: anonymous. Credentials are never read from the URL (Ingress logs keep it).
   */
  FromHandshake(handshake: Handshake, allowedOrigins: string[]): Audience {
    const token = handshake.auth?.token;
    if (typeof token === "string" && token.trim()) {
      const value = token.trim();
      return {
        key: `t:${hash(value)}`,
        headers: { authorization: value },
        anonymous: false,
      };
    }
    const authorization = header(handshake, "authorization");
    if (authorization?.trim()) {
      const value = authorization.trim();
      return {
        key: `t:${hash(value)}`,
        headers: { authorization: value },
        anonymous: false,
      };
    }
    const cookie = header(handshake, "cookie");
    const origin = header(handshake, "origin");
    if (cookie && origin && allowedOrigins.includes(origin)) {
      // Keyed by the cookies' value: a new login is a new audience.
      return {
        key: `c:${hash(cookie)}`,
        headers: { cookie, origin },
        anonymous: false,
      };
    }
    return ANONYMOUS;
  },
};
