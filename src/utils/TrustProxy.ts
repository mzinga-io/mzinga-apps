/**
 * How many reverse proxies in front of Mzinga are trusted to report the client
 * address (Express `trust proxy`). The rate limiter counts requests per client
 * address: with too few hops every client shares the proxy's address and its
 * limit; with too many, clients can choose their own address by sending
 * `X-Forwarded-For`.
 */
export const TRUST_PROXY_ENV = "MZINGA_TRUST_PROXY";

export const TrustProxy = {
  /**
   * Reads `MZINGA_TRUST_PROXY`: a number of hops, `true` (1) or `false` (0).
   * The default is 1, one ingress or load balancer. Throws on anything else,
   * so a typo stops the process at start.
   */
  Hops(env: Record<string, string | undefined> = process.env): number {
    const raw = (env[TRUST_PROXY_ENV] || "").trim().toLowerCase();
    if (!raw || raw === "true") return 1;
    if (raw === "false") return 0;
    if (/^\d{1,2}$/.test(raw)) return Number(raw);
    throw new Error(
      `${TRUST_PROXY_ENV}="${env[TRUST_PROXY_ENV]}" is not valid: use the number of proxies in front of Mzinga (0 for none), true or false`,
    );
  },
};
