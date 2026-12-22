import { Gauge, Registry } from "@prometheus-io/client";
import express from "express";
import http from "http";
import { MZingaLogger } from "../utils/MZingaLogger";

type OutboxStats = {
  pending: number;
  dead: number;
  oldestPendingAgeSeconds: number;
};
type StatsSource = { Stats(): Promise<OutboxStats> };

/** Scrapes closer together than this share one read of the outbox. */
const CACHE_MS = 10_000;

/**
 * Port for `/metrics` alone (METRICS_PORT). Without it, `/metrics` stays on
 * the public port, as in earlier versions.
 */
export const MetricsPort = (
  env: Record<string, string | undefined>,
): number | null => {
  const raw = (env.METRICS_PORT || "").trim();
  if (!raw) {
    return null;
  }
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`METRICS_PORT must be a port number, got "${raw}"`);
  }
  if (port === Number(env.PORT || 3000)) {
    throw new Error("METRICS_PORT must differ from PORT");
  }
  return port;
};

/** Serves an app that only has `/metrics` on its own port. */
export const ServeMetrics = (
  metricsApp: express.Express,
  port: number,
): http.Server => {
  const server = http.createServer(metricsApp);
  // Metrics must never stop the instance.
  server.on("error", (error) =>
    MZingaLogger.Instance?.error(
      `[METRICS] Could not listen on port ${port}: ${error.message}`,
    ),
  );
  server.listen(port);
  return server;
};

/**
 * Outbox state for monitoring, read when Prometheus scrapes. Every instance
 * reports the same numbers, since they share the outbox: aggregate them with
 * `max`, not `sum`. After a failed read the values are left out, so an alert
 * never relies on old ones.
 */
export const RegisterOutboxMetrics = (
  registry: Registry,
  source: () => StatsSource | null,
  labels: Record<string, string> = {},
  now: () => number = Date.now,
): void => {
  let cached: { at: number; stats: Promise<OutboxStats | null> } | null = null;
  const read = (): Promise<OutboxStats | null> => {
    if (!cached || now() - cached.at >= CACHE_MS) {
      const store = source();
      cached = {
        at: now(),
        stats: store
          ? store.Stats().catch((error) => {
              MZingaLogger.Instance?.warn(
                `[METRICS] Could not read the outbox: ${error}`,
              );
              return null;
            })
          : Promise.resolve(null),
      };
    }
    return cached.stats;
  };
  const gauge = (
    name: string,
    help: string,
    value: (stats: OutboxStats) => number,
  ) =>
    new Gauge({
      name,
      help,
      labelNames: Object.keys(labels),
      registers: [registry],
      async collect() {
        const stats = await read();
        if (stats) {
          this.set(labels, value(stats));
        } else {
          this.remove(labels);
        }
      },
    });
  gauge(
    "mzinga_outbox_pending_events",
    "Events that wait for delivery, retries included",
    (s) => s.pending,
  );
  gauge(
    "mzinga_outbox_dead_events",
    "Events with a destination that gave up after the maximum attempts, until they are replayed",
    (s) => s.dead,
  );
  gauge(
    "mzinga_outbox_oldest_pending_age_seconds",
    "Age of the oldest event that waits for delivery, 0 when none waits",
    (s) => s.oldestPendingAgeSeconds,
  );
};
