/** Settings of the real-time mode (`MZINGA_MODE=realtime`). */
export type RealtimeOptions = {
  /** Collections clients may subscribe to. Empty: every collection (access rules still apply). */
  collections: string[];
  /** Collections every socket is subscribed to when it connects (clients of the old WebSocket service). */
  defaultCollections: string[];
  /**
   * Origins allowed to use the session cookie on the handshake. Without a match the
   * cookie is ignored, so another site can't open a socket with a visitor's session.
   * Token and API key handshakes work from any origin.
   */
  allowedOrigins: string[];
  /** How often an authenticated socket's credential is checked again, in seconds. */
  authRecheckSeconds: number;
  /** Documents read when an audience first subscribes to a collection, to know what it can see. */
  warmupLimit: number;
  /** Document IDs remembered per audience and collection, to send deletes only to those who saw the document. */
  visibleCacheSize: number;
  /**
   * Wait after a change before reading it, in ms, so the secondaries have applied it when
   * reads go to them (`readPreference=secondaryPreferred`). 0: read at once.
   */
  readDelayMs: number;
  /** Socket.IO path. */
  path: string;
};

const list = (value?: string): string[] =>
  (value || "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);

const nonNegative = (value: string | undefined, fallback: number): number => {
  if (value === undefined || value.trim() === "") return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? Math.floor(parsed) : fallback;
};

const positive = (value: string | undefined, fallback: number): number => {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : fallback;
};

export const RealtimeSettings = {
  Parse(
    env: Record<string, string | undefined> = process.env,
  ): RealtimeOptions {
    return {
      collections: list(env.REALTIME_COLLECTIONS),
      defaultCollections: list(env.REALTIME_DEFAULT_COLLECTIONS),
      allowedOrigins: list(env.REALTIME_ALLOWED_ORIGINS),
      authRecheckSeconds: positive(env.REALTIME_AUTH_RECHECK_SECONDS, 60),
      warmupLimit: positive(env.REALTIME_WARMUP_LIMIT, 1000),
      visibleCacheSize: positive(env.REALTIME_VISIBLE_CACHE_SIZE, 10000),
      readDelayMs: nonNegative(env.REALTIME_READ_DELAY_MS, 2000),
      path: env.REALTIME_PATH || "/socket.io",
    };
  },
};
