jest.mock("../../../src/utils/MZingaLogger", () => ({
  MZingaLogger: {
    Instance: {
      error: jest.fn(),
      debug: jest.fn(),
      info: jest.fn(),
      warn: jest.fn(),
    },
  },
}));
import { describe, expect, it, jest } from "@jest/globals";
import {
  MongoMigrationClaims,
  RunExclusive,
  RunLegacyMigrations,
  STALE_CLAIM_MS,
} from "../../../src/upgrade/LegacyMigrations";
import type {
  ClaimState,
  LegacyMigration,
  MigrationClaims,
} from "../../../src/upgrade/LegacyMigrations";
import {
  EARLY_MIGRATIONS,
  LEGACY_MIGRATIONS,
} from "../../../src/upgrade/StartLegacyMigrations";
import { HasDatabaseSettings } from "../../../src/scripts/runStartupMigrations";

const payload = {} as never;

type Doc = { status: ClaimState["status"]; owner: string; heartbeatAt: number };

/**
 * Claims shared by several simulated processes, with the same rules as the
 * MongoDB claims: free, failed and stale records can be taken; done ones never.
 */
const sharedStore = (staleMs = STALE_CLAIM_MS) => {
  const docs = new Map<string, Doc>();
  const clock = { now: 0 };
  const claimsFor = (owner: string): MigrationClaims => ({
    async Claim(name) {
      const doc = docs.get(name);
      const claimable =
        !doc ||
        (doc.status !== "done" &&
          (doc.status !== "running" || doc.heartbeatAt < clock.now - staleMs));
      if (!claimable) {
        return false;
      }
      docs.set(name, { status: "running", owner, heartbeatAt: clock.now });
      return true;
    },
    async Heartbeat(name) {
      const doc = docs.get(name);
      if (doc?.status === "running" && doc.owner === owner) {
        doc.heartbeatAt = clock.now;
      }
    },
    async Status(name) {
      const doc = docs.get(name);
      return doc ? { ...doc, heartbeatAt: new Date(doc.heartbeatAt) } : null;
    },
    async Done(name) {
      docs.set(name, { ...docs.get(name)!, status: "done" });
    },
    async Failed(name) {
      docs.set(name, { ...docs.get(name)!, status: "failed" });
    },
    async Release(name) {
      const doc = docs.get(name);
      if (doc?.owner === owner) {
        doc.status = "free";
      }
    },
  });
  return { docs, clock, claimsFor };
};

const deferred = () => {
  let resolve!: (v: string) => void;
  let reject!: (e: Error) => void;
  const promise = new Promise<string>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

/** A sleep that lets other promises run and advances the clock. */
const ticking =
  (clock: { now: number }, step = 1000) =>
  async () => {
    clock.now += step;
    await new Promise((r) => setImmediate(r));
  };

describe("RunLegacyMigrations with several processes", () => {
  it("runs each migration once; the others wait and go on only when it is done", async () => {
    const store = sharedStore();
    const gate = deferred();
    const run = jest.fn(() => gate.promise);
    const migrations: LegacyMigration[] = [{ name: "m", run }];
    const opts = { sleep: ticking(store.clock), heartbeatMs: 60_000 };
    const a = RunLegacyMigrations(
      payload,
      migrations,
      store.claimsFor("a"),
      () => new Date(store.clock.now),
      opts,
    );
    const b = RunLegacyMigrations(
      payload,
      migrations,
      store.claimsFor("b"),
      () => new Date(store.clock.now),
      opts,
    );
    let bDone = false;
    void b.then(() => (bDone = true));
    // Let both start; b must still be waiting while a runs.
    for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
    expect(run).toHaveBeenCalledTimes(1);
    expect(bDone).toBe(false);
    gate.resolve("ok");
    expect(await a).toEqual({ m: "done" });
    expect(await b).toEqual({ m: "skipped" });
    expect(run).toHaveBeenCalledTimes(1);
    expect(store.docs.get("m")?.status).toBe("done");
  });

  it("doesn't retry at once a migration that failed on the process it waited for", async () => {
    const store = sharedStore();
    const gate = deferred();
    const run = jest.fn(() => gate.promise);
    const migrations: LegacyMigration[] = [{ name: "m", run }];
    const opts = { sleep: ticking(store.clock), heartbeatMs: 60_000 };
    const a = RunLegacyMigrations(
      payload,
      migrations,
      store.claimsFor("a"),
      () => new Date(store.clock.now),
      opts,
    );
    const b = RunLegacyMigrations(
      payload,
      migrations,
      store.claimsFor("b"),
      () => new Date(store.clock.now),
      opts,
    );
    for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
    gate.reject(new Error("boom"));
    expect(await a).toEqual({ m: "failed" });
    expect(await b).toEqual({ m: "failed" });
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("takes over a claim whose process stopped renewing it", async () => {
    const store = sharedStore(10_000);
    // A crashed process left a running claim.
    store.docs.set("m", { status: "running", owner: "dead", heartbeatAt: 0 });
    const run = jest.fn(async () => "ok");
    const outcome = await RunLegacyMigrations(
      payload,
      [{ name: "m", run }],
      store.claimsFor("b"),
      () => new Date(store.clock.now),
      { sleep: ticking(store.clock, 5_000) },
    );
    expect(outcome).toEqual({ m: "done" });
    expect(run).toHaveBeenCalledTimes(1);
    // It waited until the claim was stale, not before.
    expect(store.clock.now).toBeGreaterThan(10_000);
  });

  it("renews the claim while a migration runs, so a long one isn't taken over", async () => {
    jest.useFakeTimers();
    try {
      const store = sharedStore(10_000);
      const gate = deferred();
      const claims = store.claimsFor("a");
      const now = () => new Date(store.clock.now);
      const running = RunLegacyMigrations(
        payload,
        [{ name: "m", run: () => gate.promise }],
        claims,
        now,
        { heartbeatMs: 1_000 },
      );
      await Promise.resolve();
      await Promise.resolve();
      for (let i = 0; i < 30; i++) {
        store.clock.now += 1_000;
        jest.advanceTimersByTime(1_000);
        await Promise.resolve();
      }
      // 30 s later, past the 10 s stale limit: still held.
      expect(await store.claimsFor("b").Claim("m", now())).toBe(false);
      gate.resolve("ok");
      expect(await running).toEqual({ m: "done" });
    } finally {
      jest.useRealTimers();
    }
  });
});

describe("RunExclusive", () => {
  it("runs the sections of several processes one at a time", async () => {
    const store = sharedStore();
    const order: string[] = [];
    const gate = deferred();
    const opts = { sleep: ticking(store.clock) };
    const now = () => new Date(store.clock.now);
    const a = RunExclusive(
      payload,
      "files",
      async () => {
        order.push("a:start");
        await gate.promise;
        order.push("a:end");
      },
      store.claimsFor("a"),
      now,
      opts,
    );
    const b = RunExclusive(
      payload,
      "files",
      async () => {
        order.push("b:start");
      },
      store.claimsFor("b"),
      now,
      opts,
    );
    for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
    expect(order).toEqual(["a:start"]);
    gate.resolve("");
    await Promise.all([a, b]);
    expect(order).toEqual(["a:start", "a:end", "b:start"]);
    // Free again for the next start.
    expect(store.docs.get("files")?.status).toBe("free");
  });

  it("releases the lock when the section throws, and rethrows", async () => {
    const store = sharedStore();
    await expect(
      RunExclusive(
        payload,
        "files",
        async () => {
          throw new Error("bad file");
        },
        store.claimsFor("a"),
      ),
    ).rejects.toThrow("bad file");
    expect(store.docs.get("files")?.status).toBe("free");
  });

  it("runs the section anyway when the lock can't be checked", async () => {
    const claims = {
      Claim: jest.fn(async () => {
        throw new Error("not primary");
      }),
      Done: jest.fn(),
      Failed: jest.fn(),
    } as unknown as MigrationClaims;
    expect(await RunExclusive(payload, "files", async () => 7, claims)).toBe(7);
  });

  it("uses lock: records that are freed, not marked done", async () => {
    const findOneAndUpdate = jest.fn(async () => ({}));
    const updateOne = jest.fn(async () => ({}));
    const mz = {
      db: {
        connection: {
          db: {
            collection: () => ({
              findOneAndUpdate,
              updateOne,
              findOne: jest.fn(),
            }),
          },
        },
      },
    } as never;
    const claims = MongoMigrationClaims(mz, {
      prefix: "lock:",
      owner: "pod-a",
    });
    await RunExclusive(mz, "files", async () => undefined, claims);
    expect((findOneAndUpdate.mock.calls[0] as any)[0]._id).toBe("lock:files");
    expect(updateOne).toHaveBeenCalledWith(
      { _id: "lock:files", owner: "pod-a" },
      { $set: { status: "free", completedAt: expect.any(Date) } },
    );
  });
});

describe("migration phases", () => {
  it("runs the roles migration before the custom entity file import", () => {
    expect(EARLY_MIGRATIONS).toEqual(["roles-from-environment"]);
    expect(LEGACY_MIGRATIONS[0].name).toBe("roles-from-environment");
  });
});

describe("HasDatabaseSettings", () => {
  it("needs a connection string without unresolved Kubernetes references", () => {
    expect(HasDatabaseSettings(undefined)).toBe(false);
    expect(HasDatabaseSettings(" ")).toBe(false);
    expect(
      HasDatabaseSettings(
        "mongodb://$(username):$(password)@mongo:27017/$(database)",
      ),
    ).toBe(false);
    expect(
      HasDatabaseSettings("mongodb://u:p@mongo:27017/db?authSource=admin"),
    ).toBe(true);
  });
});
