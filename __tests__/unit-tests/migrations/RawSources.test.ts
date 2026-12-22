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
import { ObjectId } from "mongodb";
import {
  MigrateUserApiKeys,
  RawUserKeySource,
} from "../../../src/scripts/migrateUserApiKeys";
import type { UserKeySource } from "../../../src/scripts/migrateUserApiKeys";
import {
  MigrateWebhooks,
  RawWebhooksSource,
} from "../../../src/scripts/migrateWebhooks";
import type { WebhooksSource } from "../../../src/scripts/migrateWebhooks";
import { ApiClientKeys } from "../../../src/utils/ApiClientKeys";

type Fn = (...args: unknown[]) => Promise<unknown>;

const SECRET = "test-secret";

/** Stand-in for `mz.db.connection.db`: one fake raw collection per name. */
const rawDb = (docs: Record<string, Array<Record<string, unknown>>>) => {
  const calls = {
    find: [] as unknown[][],
    project: [] as unknown[][],
    updateOne: [] as unknown[][],
  };
  const collection = jest.fn((name: string) => ({
    find: (...args: unknown[]) => {
      calls.find.push([name, ...args]);
      // Copies, keeping the ObjectId instances (structuredClone drops their class).
      const rows = (docs[name] || []).map(({ _id, ...doc }) => ({
        ...structuredClone(doc),
        _id,
      }));
      return {
        project: (...projection: unknown[]) => {
          calls.project.push([name, ...projection]);
          return { toArray: async () => rows };
        },
        toArray: async () => rows,
      };
    },
    updateOne: jest.fn<Fn>(async (...args: unknown[]) => {
      calls.updateOne.push([name, ...args]);
      return {};
    }),
  }));
  return { db: { connection: { db: { collection } } }, collection, calls };
};

describe("RawWebhooksSource", () => {
  const webhooksId = new ObjectId("64b7f0c2a1b2c3d4e5f60801");
  const stored = {
    _id: webhooksId,
    friendlyName: "webhooks-orders",
    collectionReference: "orders",
    webhooks: [
      { id: "r1", event: "afterChange", type: "rabbitmq" },
      {
        id: "r2",
        event: "afterChange",
        type: "http",
        url: "https://erp.example.com/hook",
        envelopeVersion: "2",
      },
      { id: "r3", event: "afterDelete", type: "rabbitmq", disabled: true },
    ],
  };

  it("reads admin-webhooks from MongoDB with the stored id as a string", async () => {
    const { db, collection } = rawDb({ "admin-webhooks": [stored] });
    const docs = await RawWebhooksSource({ db }).find();
    expect(collection).toHaveBeenCalledWith("admin-webhooks");
    expect(docs).toEqual([
      {
        id: "64b7f0c2a1b2c3d4e5f60801",
        friendlyName: "webhooks-orders",
        collectionReference: "orders",
        webhooks: stored.webhooks,
      },
    ]);
  });

  it("disables rows on the stored _id, and only for documents it read", async () => {
    const { db, calls } = rawDb({ "admin-webhooks": [stored] });
    const source = RawWebhooksSource({ db });
    const rows = [{ id: "r1", event: "afterChange", disabled: true }];
    await source.disableRows("64b7f0c2a1b2c3d4e5f60801", rows);
    expect(calls.updateOne).toEqual([]);
    await source.find();
    await source.disableRows("64b7f0c2a1b2c3d4e5f60801", rows);
    await source.disableRows("unknown", rows);
    expect(calls.updateOne).toHaveLength(1);
    const [name, filter, update] = calls.updateOne[0] as [
      string,
      { _id: ObjectId },
      object,
    ];
    expect(name).toBe("admin-webhooks");
    expect(filter._id).toBeInstanceOf(ObjectId);
    expect(filter._id.equals(webhooksId)).toBe(true);
    expect(update).toEqual({ $set: { webhooks: rows } });
  });

  it("MigrateWebhooks creates the subscriptions and disables the rows through the source", async () => {
    const { db, calls } = rawDb({ "admin-webhooks": [stored] });
    const mz = {
      db,
      find: jest.fn<Fn>(async () => ({ docs: [] })),
      create: jest.fn<Fn>(async () => ({})),
      update: jest.fn<Fn>(async () => ({})),
    };
    const plan = await MigrateWebhooks(mz, {
      apply: true,
      source: RawWebhooksSource(mz),
    });
    expect(plan.map((p) => [p.key, p.target, p.envelopeVersion])).toEqual([
      ["webhooks-orders-1", "rabbitmq", "1"],
      ["webhooks-orders-2", "https://erp.example.com/hook", "2"],
    ]);
    expect(mz.create).toHaveBeenCalledTimes(2);
    expect(mz.create.mock.calls[0][0]).toMatchObject({
      collection: "event-subscriptions",
      data: { collectionSlug: "orders", targetType: "rabbitmq" },
    });
    // admin-webhooks is written through the source only, never through Mzinga.
    expect(mz.update).not.toHaveBeenCalled();
    expect(mz.find).not.toHaveBeenCalledWith(
      expect.objectContaining({ collection: "admin-webhooks" }),
    );
    const update = calls.updateOne[0][2] as {
      $set: { webhooks: { id: string; disabled?: boolean }[] };
    };
    expect(
      update.$set.webhooks.map((r) => [r.id, Boolean(r.disabled)]),
    ).toEqual([
      ["r1", true],
      ["r2", true],
      ["r3", true],
    ]);
  });

  it("MigrateWebhooks uses any source and writes nothing without apply", async () => {
    const source: WebhooksSource = {
      find: jest.fn(async () => [
        {
          id: "w1",
          collectionReference: "orders",
          webhooks: [{ id: "r1", event: "afterChange", type: "rabbitmq" }],
        },
      ]),
      disableRows: jest.fn(async () => undefined),
    };
    const mz = {
      find: jest.fn<Fn>(async () => ({ docs: [] })),
      create: jest.fn<Fn>(),
    };
    const plan = await MigrateWebhooks(mz, { apply: false, source });
    expect(plan).toEqual([
      expect.objectContaining({ webhooksId: "w1", status: "create" }),
    ]);
    expect(mz.create).not.toHaveBeenCalled();
    expect(source.disableRows).not.toHaveBeenCalled();
    await MigrateWebhooks(mz, { apply: true, source });
    expect(source.disableRows).toHaveBeenCalledWith("w1", [
      { id: "r1", event: "afterChange", type: "rabbitmq", disabled: true },
    ]);
  });
});

describe("MigrateWebhooks with a rejected subscription", () => {
  const doc = () => ({
    id: "w1",
    friendlyName: "hooks",
    collectionReference: "orders",
    webhooks: [
      { id: "r1", event: "afterChange", type: "rabbitmq" },
      {
        id: "r2",
        event: "afterChange",
        type: "http",
        url: "http://legacy.example.com/hook",
      },
    ],
  });

  it("reports it, keeps its rows enabled and still migrates the others", async () => {
    const stored = doc();
    const source: WebhooksSource = {
      find: jest.fn(async () => [stored]),
      disableRows: jest.fn(async () => undefined),
    };
    const mz = {
      find: jest.fn<Fn>(async () => ({ docs: [] })),
      create: jest.fn<Fn>(async (args: any) => {
        if (args.data.targetType === "http") {
          throw new Error("The following field is invalid: url");
        }
        return {};
      }),
    };
    const plan = await MigrateWebhooks(mz, { apply: true, source });
    expect(plan.map((p) => [p.key, p.status, p.error])).toEqual([
      ["hooks-1", "create", undefined],
      ["hooks-2", "failed", "The following field is invalid: url"],
    ]);
    expect(source.disableRows).toHaveBeenCalledWith("w1", [
      { id: "r1", event: "afterChange", type: "rabbitmq", disabled: true },
      {
        id: "r2",
        event: "afterChange",
        type: "http",
        url: "http://legacy.example.com/hook",
      },
    ]);
  });

  it("writes nothing to admin-webhooks when every subscription is rejected", async () => {
    const source: WebhooksSource = {
      find: jest.fn(async () => [doc()]),
      disableRows: jest.fn(async () => undefined),
    };
    const mz = {
      find: jest.fn<Fn>(async () => ({ docs: [] })),
      create: jest.fn<Fn>(async () => {
        throw new Error("rejected");
      }),
    };
    const plan = await MigrateWebhooks(mz, { apply: true, source });
    expect(plan.map((p) => p.status)).toEqual(["failed", "failed"]);
    expect(source.disableRows).not.toHaveBeenCalled();
  });
});

describe("RawUserKeySource", () => {
  const botId = new ObjectId("64b7f0c2a1b2c3d4e5f60901");
  const brokenId = new ObjectId("64b7f0c2a1b2c3d4e5f60902");
  const users = [
    {
      _id: botId,
      email: "bot@example.com",
      roles: ["editor"],
      apiKey: "enc:3f0c2a1e-9b7d-4c55-8a10-6e2f4b9d7c31",
    },
    { _id: brokenId, email: "broken@example.com", roles: [], apiKey: "bad" },
  ];
  const decrypt = jest.fn((value: string) => {
    if (!value.startsWith("enc:")) {
      throw new Error("bad decrypt");
    }
    return value.slice(4);
  });

  it("reads users with an enabled string key and decrypts it", async () => {
    const { db, calls } = rawDb({ users });
    const found = await RawUserKeySource({ db, decrypt }).find();
    expect(calls.find).toEqual([
      ["users", { enableAPIKey: true, apiKey: { $type: "string" } }],
    ]);
    expect(calls.project).toEqual([
      ["users", { email: 1, roles: 1, apiKey: 1 }],
    ]);
    expect(decrypt).toHaveBeenCalledWith(
      "enc:3f0c2a1e-9b7d-4c55-8a10-6e2f4b9d7c31",
    );
    expect(found).toEqual([
      {
        id: "64b7f0c2a1b2c3d4e5f60901",
        email: "bot@example.com",
        roles: ["editor"],
        apiKey: "3f0c2a1e-9b7d-4c55-8a10-6e2f4b9d7c31",
      },
      // A key that can't be decrypted is left out.
      {
        id: "64b7f0c2a1b2c3d4e5f60902",
        email: "broken@example.com",
        roles: [],
        apiKey: undefined,
      },
    ]);
  });

  it("disables the key on the stored _id, and only for users it read", async () => {
    const { db, calls } = rawDb({ users });
    const source = RawUserKeySource({ db, decrypt });
    await source.disable("64b7f0c2a1b2c3d4e5f60901");
    expect(calls.updateOne).toEqual([]);
    await source.find();
    await source.disable("64b7f0c2a1b2c3d4e5f60901");
    await source.disable("unknown");
    expect(calls.updateOne).toHaveLength(1);
    const [name, filter, update] = calls.updateOne[0] as [
      string,
      { _id: ObjectId },
      object,
    ];
    expect(name).toBe("users");
    expect(filter._id.equals(botId)).toBe(true);
    expect(update).toEqual({ $set: { enableAPIKey: false } });
  });

  it("MigrateUserApiKeys creates a client with the decrypted key, skips undecryptable ones and disables through the source", async () => {
    const { db, calls } = rawDb({ users });
    const created: Array<Record<string, unknown>> = [];
    const mz = {
      db,
      decrypt,
      secret: SECRET,
      collections: {},
      find: jest.fn<Fn>(async () => ({ totalDocs: 0, docs: [] })),
      create: jest.fn<Fn>(async (args: unknown) => {
        created.push((args as { data: Record<string, unknown> }).data);
        return {};
      }),
      update: jest.fn<Fn>(),
    };
    const plan = await MigrateUserApiKeys(mz, {
      apply: true,
      disableUserKeys: true,
      source: RawUserKeySource(mz),
    });
    expect(plan).toEqual([
      expect.objectContaining({
        userId: "64b7f0c2a1b2c3d4e5f60901",
        clientName: "user:bot@example.com",
        roles: ["editor"],
        status: "create",
      }),
    ]);
    expect(created).toHaveLength(1);
    expect(created[0].keyIndex).toBe(
      ApiClientKeys.Index("3f0c2a1e-9b7d-4c55-8a10-6e2f4b9d7c31", SECRET),
    );
    expect(JSON.stringify(created[0])).not.toContain("3f0c2a1e-9b7d");
    expect(mz.update).not.toHaveBeenCalled();
    expect(calls.updateOne).toHaveLength(1);
    expect((calls.updateOne[0][1] as { _id: ObjectId })._id.equals(botId)).toBe(
      true,
    );
  });

  it("MigrateUserApiKeys keeps the users' keys when disableUserKeys is false", async () => {
    const source: UserKeySource = {
      find: jest.fn(async () => [
        { id: "u1", email: "bot@example.com", roles: [], apiKey: "k" },
      ]),
      disable: jest.fn(async () => undefined),
    };
    const mz = {
      secret: SECRET,
      collections: {},
      find: jest.fn<Fn>(async () => ({ totalDocs: 0, docs: [] })),
      create: jest.fn<Fn>(async () => ({})),
    };
    await MigrateUserApiKeys(mz, {
      apply: true,
      disableUserKeys: false,
      source,
    });
    expect(mz.create).toHaveBeenCalledTimes(1);
    expect(
      (mz.create.mock.calls[0][0] as { data: { roles: string[] } }).data.roles,
    ).toEqual(["integration"]);
    expect(source.disable).not.toHaveBeenCalled();
  });
});
