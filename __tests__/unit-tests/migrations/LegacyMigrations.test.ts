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
  RunLegacyMigrations,
  STALE_CLAIM_MS,
} from "../../../src/upgrade/LegacyMigrations";
import type {
  LegacyMigration,
  MigrationClaims,
} from "../../../src/upgrade/LegacyMigrations";
import { LEGACY_MIGRATIONS } from "../../../src/upgrade/StartLegacyMigrations";

type Fn = (...args: unknown[]) => Promise<unknown>;

const NOW = new Date("2026-12-17T10:00:00.000Z");
const payload = {} as never;

/** In-memory claims: a name is claimable until it is done. */
const fakeClaims = (done: string[] = []) => {
  const state = new Map<string, string>(done.map((n) => [n, "done"]));
  const claims = {
    state,
    Claim: jest.fn(async (name: string) => {
      if (state.get(name) === "done") {
        return false;
      }
      state.set(name, "running");
      return true;
    }),
    Done: jest.fn(async (name: string) => {
      state.set(name, "done");
    }),
    Failed: jest.fn(async (name: string) => {
      state.set(name, "failed");
    }),
  };
  return claims as typeof claims & MigrationClaims;
};

const migration = (
  name: string,
  run: () => Promise<string> = async () => `${name} ok`,
): LegacyMigration & { run: jest.Mock } => ({
  name,
  run: jest.fn(run) as never,
});

describe("RunLegacyMigrations", () => {
  it("runs a claimed migration and records it as done", async () => {
    const claims = fakeClaims();
    const a = migration("a");
    const outcome = await RunLegacyMigrations(payload, [a], claims, () => NOW);
    expect(outcome).toEqual({ a: "done" });
    expect(a.run).toHaveBeenCalledWith(payload);
    expect(claims.Claim).toHaveBeenCalledWith("a", NOW);
    expect(claims.Done).toHaveBeenCalledWith("a", "a ok", NOW);
    expect(claims.Failed).not.toHaveBeenCalled();
  });

  it("skips a migration it can't claim, without running it", async () => {
    const claims = fakeClaims(["a"]);
    const a = migration("a");
    const b = migration("b");
    const outcome = await RunLegacyMigrations(payload, [a, b], claims);
    expect(outcome).toEqual({ a: "skipped", b: "done" });
    expect(a.run).not.toHaveBeenCalled();
    expect(claims.Done).not.toHaveBeenCalledWith(
      "a",
      expect.anything(),
      expect.anything(),
    );
  });

  it("records a failure and goes on with the next migration", async () => {
    const claims = fakeClaims();
    const a = migration("a", async () => {
      throw new Error("boom");
    });
    const b = migration("b");
    const outcome = await RunLegacyMigrations(payload, [a, b], claims);
    expect(outcome).toEqual({ a: "failed", b: "done" });
    expect(claims.Failed).toHaveBeenCalledWith("a", "boom");
    expect(claims.Done).not.toHaveBeenCalledWith(
      "a",
      expect.anything(),
      expect.anything(),
    );
    expect(b.run).toHaveBeenCalled();
  });

  it("retries a failed migration on the next run", async () => {
    const claims = fakeClaims();
    let fail = true;
    const a = migration("a", async () => {
      if (fail) {
        throw new Error("boom");
      }
      return "ok";
    });
    expect(await RunLegacyMigrations(payload, [a], claims)).toEqual({
      a: "failed",
    });
    fail = false;
    expect(await RunLegacyMigrations(payload, [a], claims)).toEqual({
      a: "done",
    });
    expect(await RunLegacyMigrations(payload, [a], claims)).toEqual({
      a: "skipped",
    });
    expect(a.run).toHaveBeenCalledTimes(2);
  });

  it("skips a migration when the claim itself throws", async () => {
    const claims = fakeClaims();
    claims.Claim.mockImplementationOnce(async () => {
      throw new Error("not primary");
    });
    const a = migration("a");
    const b = migration("b");
    const outcome = await RunLegacyMigrations(payload, [a, b], claims);
    expect(outcome).toEqual({ a: "skipped", b: "done" });
    expect(a.run).not.toHaveBeenCalled();
    expect(claims.Failed).not.toHaveBeenCalled();
  });

  it("never throws, even when recording the outcome fails", async () => {
    const claims = fakeClaims();
    claims.Failed.mockImplementation(async () => {
      throw new Error("db down");
    });
    const a = migration("a", () => Promise.reject("not an Error"));
    await expect(RunLegacyMigrations(payload, [a], claims)).resolves.toEqual({
      a: "failed",
    });
    expect(claims.Failed).toHaveBeenCalledWith("a", "not an Error");

    // Done failing counts as a failed run: it is retried at the next start.
    const other = fakeClaims();
    other.Done.mockImplementation(async () => {
      throw new Error("db down");
    });
    await expect(
      RunLegacyMigrations(payload, [migration("b")], other),
    ).resolves.toEqual({ b: "failed" });
    expect(other.Failed).toHaveBeenCalledWith("b", "db down");
  });
});

describe("MongoMigrationClaims", () => {
  const fakeDb = () => {
    const findOneAndUpdate = jest.fn<Fn>(async () => ({ value: {} }));
    const updateOne = jest.fn<Fn>(async () => ({}));
    const collection = jest.fn<(name: string) => unknown>(() => ({
      findOneAndUpdate,
      updateOne,
    }));
    const mz = { db: { connection: { db: { collection } } } } as never;
    return { mz, collection, findOneAndUpdate, updateOne };
  };

  it("claims with an upsert on apps-migrations, taking over stale claims", async () => {
    const { mz, collection, findOneAndUpdate } = fakeDb();
    expect(
      await MongoMigrationClaims(mz, { owner: "pod-a" }).Claim("x", NOW),
    ).toBe(true);
    expect(collection).toHaveBeenCalledWith("apps-migrations");
    const stale = new Date(NOW.getTime() - STALE_CLAIM_MS);
    expect(findOneAndUpdate).toHaveBeenCalledWith(
      {
        _id: "legacy:x",
        status: { $ne: "done" },
        $or: [
          { status: { $ne: "running" } },
          { heartbeatAt: { $lt: stale } },
          { heartbeatAt: { $exists: false }, startedAt: { $lt: stale } },
        ],
      },
      {
        $set: {
          status: "running",
          owner: "pod-a",
          startedAt: NOW,
          heartbeatAt: NOW,
        },
      },
      { upsert: true, returnDocument: "after" },
    );
    expect(STALE_CLAIM_MS).toBe(2 * 60 * 1000);
  });

  it("returns false on a duplicate key (done, or held by another pod)", async () => {
    const { mz, findOneAndUpdate } = fakeDb();
    findOneAndUpdate.mockRejectedValue(
      Object.assign(new Error("E11000 duplicate key"), { code: 11000 }),
    );
    expect(await MongoMigrationClaims(mz).Claim("x", NOW)).toBe(false);
  });

  it("rethrows other errors", async () => {
    const { mz, findOneAndUpdate } = fakeDb();
    findOneAndUpdate.mockRejectedValue(
      Object.assign(new Error("not primary"), { code: 10107 }),
    );
    await expect(MongoMigrationClaims(mz).Claim("x", NOW)).rejects.toThrow(
      "not primary",
    );
  });

  it("records done with the summary and clears the error", async () => {
    const { mz, updateOne } = fakeDb();
    await MongoMigrationClaims(mz).Done("x", "3 created", NOW);
    expect(updateOne).toHaveBeenCalledWith(
      { _id: "legacy:x" },
      {
        $set: { status: "done", completedAt: NOW, summary: "3 created" },
        $unset: { error: "" },
      },
    );
  });

  it("records failed with the error, at most 500 characters", async () => {
    const { mz, updateOne } = fakeDb();
    await MongoMigrationClaims(mz).Failed("x", "e".repeat(600));
    expect(updateOne).toHaveBeenCalledWith(
      { _id: "legacy:x" },
      { $set: { status: "failed", error: "e".repeat(500) } },
    );
  });
});

describe("LEGACY_MIGRATIONS", () => {
  it("lists the 1.x migrations in order", () => {
    expect(LEGACY_MIGRATIONS.map((m) => m.name)).toEqual([
      "roles-from-environment",
      "admin-webhooks-to-event-subscriptions",
      "user-api-keys-to-api-clients",
      "admin-operations-to-audit-log",
      "stories-shared-body",
    ]);
  });

  it("copies the 1.x role lists from process.env first", async () => {
    const original = process.env.PAYLOAD_PUBLIC_CONTENT_WRITE_ROLES;
    process.env.PAYLOAD_PUBLIC_CONTENT_WRITE_ROLES = "admin,editor,writer";
    try {
      const create = jest.fn<Fn>(async () => ({}));
      const mz = {
        collections: { roles: {} },
        find: jest.fn<Fn>(async () => ({ docs: [] })),
        create,
        update: jest.fn<Fn>(),
      };
      const [roles] = LEGACY_MIGRATIONS;
      expect(await roles.run(mz as never)).toBe("1 role(s) created, 0 updated");
      expect(create).toHaveBeenCalledWith(
        expect.objectContaining({
          collection: "roles",
          data: expect.objectContaining({ id: "writer", contentWrite: true }),
        }),
      );
    } finally {
      if (original === undefined) {
        delete process.env.PAYLOAD_PUBLIC_CONTENT_WRITE_ROLES;
      } else {
        process.env.PAYLOAD_PUBLIC_CONTENT_WRITE_ROLES = original;
      }
    }
  });

  it("all run on a database without legacy data", async () => {
    const find = jest.fn(() => ({
      project: () => ({ toArray: async () => [] }),
      toArray: async () => [],
    }));
    const collection = jest.fn<(name: string) => unknown>(() => ({ find }));
    const mz = {
      collections: {},
      db: { connection: { db: { collection } } },
      find: jest.fn<Fn>(async () => ({ docs: [], totalDocs: 0 })),
      create: jest.fn<Fn>(),
    };
    const claims = fakeClaims();
    const outcome = await RunLegacyMigrations(
      mz as never,
      LEGACY_MIGRATIONS,
      claims,
    );
    expect(outcome).toEqual({
      "roles-from-environment": "done",
      "admin-webhooks-to-event-subscriptions": "done",
      "user-api-keys-to-api-clients": "done",
      "admin-operations-to-audit-log": "done",
      "stories-shared-body": "done",
    });
    expect(collection.mock.calls.map((c) => c[0])).toEqual([
      "admin-webhooks",
      "users",
      "admin-operations",
    ]);
    expect(mz.create).not.toHaveBeenCalled();
    expect(claims.Done).toHaveBeenCalledWith(
      "roles-from-environment",
      "no roles collection",
      expect.any(Date),
    );
    expect(claims.Done).toHaveBeenCalledWith(
      "admin-operations-to-audit-log",
      "0 record(s) copied into the audit log",
      expect.any(Date),
    );
  });
});
