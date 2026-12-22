jest.mock("../../../src/utils/MZingaLogger", () => ({
  MZingaLogger: { Instance: { error: jest.fn(), warn: jest.fn() } },
}));
import { describe, expect, it, jest } from "@jest/globals";
import { Registry } from "@prometheus-io/client";
import {
  MetricsPort,
  RegisterOutboxMetrics,
} from "../../../src/operations/Metrics";

describe("metrics port", () => {
  it("is off unless METRICS_PORT is set", () => {
    expect(MetricsPort({})).toBeNull();
    expect(MetricsPort({ METRICS_PORT: " " })).toBeNull();
    expect(MetricsPort({ METRICS_PORT: "8888", PORT: "3000" })).toBe(8888);
  });

  it.each([
    [{ METRICS_PORT: "http" }, "port number"],
    [{ METRICS_PORT: "70000" }, "port number"],
    [{ METRICS_PORT: "3000" }, "differ"],
    [{ METRICS_PORT: "8080", PORT: "8080" }, "differ"],
  ])("refuses %j", (env, message) => {
    expect(() => MetricsPort(env)).toThrow(message);
  });
});

describe("outbox metrics", () => {
  const stats = { pending: 3, dead: 1, oldestPendingAgeSeconds: 42 };
  const setup = (read: () => Promise<typeof stats>) => {
    const registry = new Registry();
    const Stats = jest.fn(read);
    const clock = { now: 1_000_000 };
    let store: { Stats: typeof Stats } | null = { Stats };
    RegisterOutboxMetrics(
      registry,
      () => store,
      { tenant: "a" },
      () => clock.now,
    );
    return {
      Stats,
      clock,
      stop: () => (store = null),
      lines: async () =>
        (await registry.metrics())
          .split("\n")
          .filter((l) => l.startsWith("mzinga_")),
    };
  };

  it("reports the outbox with one read for the three metrics and close scrapes", async () => {
    const { Stats, clock, lines } = setup(async () => stats);
    const expected = [
      'mzinga_outbox_pending_events{tenant="a"} 3',
      'mzinga_outbox_dead_events{tenant="a"} 1',
      'mzinga_outbox_oldest_pending_age_seconds{tenant="a"} 42',
    ];
    expect(await lines()).toEqual(expected);
    clock.now += 9_000;
    expect(await lines()).toEqual(expected);
    expect(Stats).toHaveBeenCalledTimes(1);
    clock.now += 2_000;
    await lines();
    expect(Stats).toHaveBeenCalledTimes(2);
  });

  it("leaves the values out when the outbox can't be read, and still answers", async () => {
    let fail = false;
    const { clock, lines, stop } = setup(async () => {
      if (fail) throw new Error("no primary");
      return stats;
    });
    expect(await lines()).toHaveLength(3);
    fail = true;
    clock.now += 11_000;
    expect(await lines()).toEqual([]);
    fail = false;
    clock.now += 11_000;
    expect(await lines()).toHaveLength(3);
    stop();
    clock.now += 11_000;
    expect(await lines()).toEqual([]);
  });
});
