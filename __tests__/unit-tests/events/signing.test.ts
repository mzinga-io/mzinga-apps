jest.mock("../../../src/components/fields/DeliveryLogField", () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock("../../../src/components/fields/SigningSecretField", () => ({
  __esModule: true,
  default: () => null,
}));

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from "@jest/globals";
import { createHmac } from "crypto";
import type { FieldBase } from "mzinga/dist/fields/config/types";
import EventSubscriptions from "../../../src/collections/Admin/EventSubscriptions";
import { Outbox } from "../../../src/events/outbox/OutboxStore";
import type {
  OutboxRecord,
  OutboxStore,
} from "../../../src/events/outbox/OutboxStore";
import {
  CreateDeliver,
  SigningSecrets,
} from "../../../src/events/outbox/StartOutbox";
import {
  ActiveSecrets,
  Decrypt,
  Encrypt,
  GenerateSigningSecret,
  RotateSecrets,
  SecretKeys,
  SignatureHeader,
  SignedHeaders,
} from "../../../src/events/subscriptions/Signing";
import {
  RESPONSE_EXTRAS_CONTEXT,
  SECRET_WRITE_CONTEXT,
} from "../../../src/events/subscriptions/SubscriptionModel";
import type {
  EventSubscriptionDoc,
  StoredSecret,
} from "../../../src/events/subscriptions/SubscriptionModel";
import {
  eventSubscriptionsEndpoints,
  rotateSecret,
  sendTestEvent,
} from "../../../src/management/eventSubscriptionsEndpoints";
import { OpenApiDocument } from "../../../src/management/openapi";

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

const KEY_A = Buffer.alloc(32, 1).toString("base64");
const KEY_B = Buffer.alloc(32, 2).toString("base64");
const T0 = new Date("2026-12-14T10:00:00.000Z");

describe("signing secrets (ES3)", () => {
  it("reads keys: a single key, ids for rotation, PAYLOAD_SECRET fallback", () => {
    expect(SecretKeys({ MZINGA_SECRETS_KEY: KEY_A }).map((k) => k.id)).toEqual([
      "k1",
    ]);
    const rotated = SecretKeys({
      MZINGA_SECRETS_KEY: `new:${KEY_B}, old:${KEY_A}`,
    });
    expect(rotated.map((k) => k.id)).toEqual(["new", "old"]);
    expect(rotated[0].key).toEqual(Buffer.alloc(32, 2));
    // A passphrase that isn't a 32-byte base64 key is hashed into one.
    expect(
      SecretKeys({ MZINGA_SECRETS_KEY: "passphrase" })[0].key,
    ).toHaveLength(32);
    expect(SecretKeys({ PAYLOAD_SECRET: "p" }).map((k) => k.id)).toEqual([
      "payload",
    ]);
    expect(SecretKeys({})).toEqual([]);
  });

  it("encrypts with the current key and decrypts with any configured key", () => {
    const old = SecretKeys({ MZINGA_SECRETS_KEY: `old:${KEY_A}` });
    const stored = Encrypt("whsec_abc", old);
    expect(stored.keyId).toBe("old");
    expect(stored.ciphertext).not.toContain("abc");
    const both = SecretKeys({
      MZINGA_SECRETS_KEY: `new:${KEY_B},old:${KEY_A}`,
    });
    expect(Decrypt(stored, both)).toBe("whsec_abc");
    expect(Encrypt("x", both).keyId).toBe("new");
    expect(() =>
      Decrypt(stored, SecretKeys({ MZINGA_SECRETS_KEY: `new:${KEY_B}` })),
    ).toThrow('Encryption key "old" is not configured');
    expect(() =>
      Decrypt({ ...stored, tag: Buffer.alloc(16).toString("base64") }, old),
    ).toThrow();
    expect(() => Encrypt("x", [])).toThrow("MZINGA_SECRETS_KEY");
  });

  it("goes on reading what was stored before MZINGA_SECRETS_KEY was set", () => {
    const before = Encrypt("whsec_abc", SecretKeys({ PAYLOAD_SECRET: "p" }));
    const env = { PAYLOAD_SECRET: "p", MZINGA_SECRETS_KEY: KEY_A };
    expect(Decrypt(before, SecretKeys(env))).toBe("whsec_abc");
    // New ones only with the configured key.
    expect(Encrypt("x", SecretKeys(env)).keyId).toBe("k1");
    expect(() =>
      Decrypt(before, SecretKeys({ ...env, PAYLOAD_SECRET: "other" })),
    ).toThrow();
  });

  it("generates whsec_ secrets of 32 random bytes", () => {
    const secret = GenerateSigningSecret();
    expect(secret).toMatch(/^whsec_/);
    expect(Buffer.from(secret.slice(6), "base64")).toHaveLength(32);
    expect(GenerateSigningSecret()).not.toBe(secret);
  });

  it("rotates with a grace period for the previous secret only", () => {
    const keys = SecretKeys({ MZINGA_SECRETS_KEY: KEY_A });
    const first = RotateSecrets([], 1, keys, T0, 0);
    expect(first.secrets).toHaveLength(1);
    const later = new Date(T0.getTime() + 1000);
    const second = RotateSecrets(first.secrets, 2, keys, later, 3600);
    expect(second.secrets.map((s) => [s.version, s.expiresAt])).toEqual([
      [2, null],
      [1, new Date(later.getTime() + 3600_000).toISOString()],
    ]);
    expect(Decrypt(second.secrets[0], keys)).toBe(second.secret);
    expect(ActiveSecrets(second.secrets, later).map((s) => s.version)).toEqual([
      2, 1,
    ]);
    expect(
      ActiveSecrets(second.secrets, new Date(later.getTime() + 3600_001)).map(
        (s) => s.version,
      ),
    ).toEqual([2]);
    const third = RotateSecrets(second.secrets, 3, keys, later, 0);
    expect(third.secrets.map((s) => s.version)).toEqual([3]);
  });
});

describe("Standard Webhooks signatures (ES2)", () => {
  it("matches the Standard Webhooks reference vector", () => {
    expect(
      SignatureHeader(
        ["whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw"],
        "msg_p5jXN8AQM9LWM0D4loKWxJek",
        1614265330,
        '{"test": 2432232314}',
      ),
    ).toBe("v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=");
  });

  it("signs with every active secret and sets the three headers", () => {
    const headers = SignedHeaders(
      ["whsec_" + KEY_A, "whsec_" + KEY_B],
      "01ABC",
      "{}",
      T0,
    );
    expect(headers["webhook-id"]).toBe("01ABC");
    expect(headers["webhook-timestamp"]).toBe(String(T0.getTime() / 1000));
    expect(headers["webhook-signature"].split(" ")).toHaveLength(2);
  });
});

const keysEnv = { MZINGA_SECRETS_KEY: KEY_A };

const subscriptionWithSecret = (): {
  doc: EventSubscriptionDoc;
  secret: string;
} => {
  const { secret, secrets } = RotateSecrets(
    [],
    1,
    SecretKeys(keysEnv),
    new Date(),
    0,
  );
  return {
    secret,
    doc: {
      id: "s1",
      key: "orders-to-erp",
      enabled: true,
      collectionSlug: "orders",
      events: ["afterChange"],
      targetType: "http",
      url: "https://erp.example.com/hook",
      envelopeVersion: "2",
      signingEnabled: true,
      signingSecrets: secrets,
      secretVersion: 1,
    },
  };
};

describe("relay signs v2 HTTP deliveries", () => {
  type Fn = (...args: unknown[]) => Promise<unknown>;
  const outboxRecord = (
    version: 1 | 2,
    source: "subscription" | "env" = "subscription",
  ): OutboxRecord => ({
    eventId: "01JF00000000000000000000AA",
    type: "HOOKSURL_ORDERS_AFTERCHANGE",
    v2Body: '{"id":"01JF00000000000000000000AA"}',
    v1Body: '{"hook":{}}',
    destinations: [
      {
        index: 0,
        target: { type: "http", url: "https://erp.example.com/hook" },
        envelopeVersion: version,
        source,
        subscriptionId: source === "subscription" ? "s1" : undefined,
        status: "pending",
        attempts: 0,
        nextAttemptAt: T0,
      },
    ],
    status: "pending",
    nextAttemptAt: T0,
    createdAt: T0,
    updatedAt: T0,
  });

  it("adds a signature a receiver can verify with the secret it was given", async () => {
    const { doc, secret } = subscriptionWithSecret();
    const fetchMock = jest.fn<Fn>(async () => ({
      ok: true,
      status: 200,
      statusText: "OK",
    }));
    const deliver = CreateDeliver(
      keysEnv,
      fetchMock as unknown as typeof fetch,
      {
        HasSubscriptionDocuments: () => true,
        GetSubscriptionDocument: () => doc,
      },
    );
    const record = outboxRecord(2);
    await deliver(record, record.destinations[0]);
    const [, init] = fetchMock.mock.calls[0] as [
      string,
      { headers: Record<string, string>; body: string },
    ];
    const {
      "webhook-id": id,
      "webhook-timestamp": timestamp,
      "webhook-signature": signature,
    } = init.headers;
    const expected = createHmac(
      "sha256",
      Buffer.from(secret.slice(6), "base64"),
    )
      .update(`${id}.${timestamp}.${init.body}`)
      .digest("base64");
    expect(id).toBe(record.eventId);
    expect(signature).toBe(`v1,${expected}`);
    expect(init.headers["Content-Type"]).toBe("application/cloudevents+json");
  });

  it("never signs v1 or unsigned subscriptions", async () => {
    const { doc } = subscriptionWithSecret();
    const fetchMock = jest.fn<Fn>(async () => ({
      ok: true,
      status: 200,
      statusText: "OK",
    }));
    const lookup = {
      HasSubscriptionDocuments: () => true,
      GetSubscriptionDocument: () => doc,
    };
    const deliver = CreateDeliver(
      keysEnv,
      fetchMock as unknown as typeof fetch,
      lookup,
    );
    const v1 = outboxRecord(1);
    await deliver(v1, v1.destinations[0]);
    expect(
      (fetchMock.mock.calls[0][1] as { headers: object }).headers,
    ).toStrictEqual({
      "Content-Type": "application/json",
    });
    doc.signingEnabled = false;
    const v2 = outboxRecord(2);
    await deliver(v2, v2.destinations[0]);
    expect(
      (fetchMock.mock.calls[1][1] as { headers: object }).headers,
    ).toStrictEqual({
      "Content-Type": "application/cloudevents+json",
    });
  });

  it("signs env v2 deliveries with HOOKS_SIGNING_SECRET", () => {
    expect(
      SigningSecrets({ HOOKS_SIGNING_SECRET: "whsec_x" }, { source: "env" }),
    ).toEqual(["whsec_x"]);
    expect(SigningSecrets({}, { source: "env" })).toEqual([]);
    expect(
      SigningSecrets({ HOOKS_SIGNING_SECRET: "whsec_x" }, { source: "db" }),
    ).toEqual([]);
  });

  it("fails the attempt when the secret can't be decrypted", () => {
    const { doc } = subscriptionWithSecret();
    expect(() =>
      SigningSecrets(
        { MZINGA_SECRETS_KEY: `other:${KEY_B}` },
        { source: "subscription" },
        doc,
      ),
    ).toThrow("is not configured");
  });
});

describe("event-subscriptions: secrets in the collection", () => {
  const OLD_ENV = process.env.MZINGA_SECRETS_KEY;
  beforeEach(() => {
    process.env.MZINGA_SECRETS_KEY = KEY_A;
  });
  afterEach(() => {
    process.env.MZINGA_SECRETS_KEY = OLD_ENV;
  });
  const beforeChange = EventSubscriptions.hooks.beforeChange[0] as (
    args: object,
  ) => Record<string, unknown>;
  const field = (name: string) =>
    EventSubscriptions.fields.find(
      (f) => (f as FieldBase).name === name,
    ) as FieldBase & {
      validate: (value: unknown, args: object) => unknown;
      hidden?: boolean;
    };

  it("keeps the encrypted secrets hidden", () => {
    expect(field("signingSecrets").hidden).toBe(true);
  });

  it("creates the first secret when signing is enabled and returns it once", () => {
    const context: Record<string, unknown> = {};
    const data = beforeChange({
      req: { context },
      data: { signingEnabled: true },
    });
    expect(data.secretVersion).toBe(1);
    expect((data.signingSecrets as StoredSecret[])[0]).toMatchObject({
      version: 1,
      keyId: "k1",
    });
    const { secret } = context[RESPONSE_EXTRAS_CONTEXT] as { secret: string };
    expect(
      Decrypt(
        (data.signingSecrets as StoredSecret[])[0],
        SecretKeys(process.env),
      ),
    ).toBe(secret);
  });

  it("ignores secrets sent by a client, and drops them when signing is disabled", () => {
    const { doc } = subscriptionWithSecret();
    const forged = beforeChange({
      req: { context: {} },
      originalDoc: doc,
      data: { signingSecrets: [{ version: 9 }], secretVersion: 9 },
    });
    expect(forged.signingSecrets).toEqual(doc.signingSecrets);
    expect(forged.secretVersion).toBe(1);
    const disabled = beforeChange({
      req: { context: {} },
      originalDoc: doc,
      data: { signingEnabled: false },
    });
    expect(disabled).toMatchObject({
      signingSecrets: [],
      secretVersion: null,
      rotatedAt: null,
    });
  });

  it("lets Mzinga's own code write rotated secrets", () => {
    const { doc } = subscriptionWithSecret();
    const rotated = RotateSecrets(
      doc.signingSecrets,
      2,
      SecretKeys(process.env),
      new Date(),
      60,
    );
    const data = beforeChange({
      req: { context: { [SECRET_WRITE_CONTEXT]: true } },
      originalDoc: doc,
      data: { signingSecrets: rotated.secrets, secretVersion: 2 },
    });
    expect(
      (data.signingSecrets as StoredSecret[]).map((s) => s.version),
    ).toEqual([2, 1]);
  });

  it("allows signing only for v2 HTTP targets", () => {
    const validate = field("signingEnabled").validate;
    expect(
      validate(true, {
        siblingData: { targetType: "http", envelopeVersion: "2" },
      }),
    ).toBe(true);
    expect(
      validate(true, {
        siblingData: { targetType: "http", envelopeVersion: "1" },
      }),
    ).toMatch(/needs envelope v2/);
    expect(
      validate(true, {
        siblingData: { targetType: "rabbitmq", envelopeVersion: "2" },
      }),
    ).toMatch(/HTTP targets only/);
    expect(validate(false, { siblingData: {} })).toBe(true);
  });
});

describe("management API: rotate secret and test event", () => {
  type Fn = (...args: unknown[]) => Promise<unknown>;
  const OLD_ENV = process.env.MZINGA_SECRETS_KEY;
  beforeEach(() => {
    process.env.MZINGA_SECRETS_KEY = KEY_A;
  });
  afterEach(() => {
    process.env.MZINGA_SECRETS_KEY = OLD_ENV;
    Outbox.store = null;
  });

  const fakeRes = () => {
    const res = {
      statusCode: 0,
      body: undefined as unknown,
      status(code: number) {
        res.statusCode = code;
        return res;
      },
      json(body: unknown) {
        res.body = body;
        return res;
      },
      set() {
        return res;
      },
    };
    return res;
  };
  const admin = { id: "u1", roles: ["admin"], collection: "api-clients" };
  const call = async (
    handler: (req: never, res: never) => Promise<void>,
    doc: EventSubscriptionDoc,
    req: Record<string, unknown> = {},
  ) => {
    const payload = {
      findByID: jest.fn<Fn>(async () => doc),
      update: jest.fn<Fn>(async (args) => ({
        ...doc,
        ...(args as { data: object }).data,
      })),
      logger: { info: jest.fn(), error: jest.fn() },
    };
    const res = fakeRes();
    await handler(
      {
        user: admin,
        payload,
        params: { id: "s1" },
        body: {},
        headers: {},
        query: {},
        context: {},
        ...req,
      } as never,
      res as never,
    );
    return { res, payload, body: res.body as Record<string, unknown> };
  };

  it("rotates: new version, secret returned once, previous kept for the grace period", async () => {
    const { doc } = subscriptionWithSecret();
    const { res, payload, body } = await call(rotateSecret, doc, {
      body: { graceSeconds: 600 },
    });
    expect(res.statusCode).toBe(200);
    expect(payload.findByID.mock.calls[0][0]).toMatchObject({
      showHiddenFields: true,
      overrideAccess: false,
    });
    const update = payload.update.mock.calls[0][0] as {
      data: { signingSecrets: StoredSecret[]; secretVersion: number };
      context: Record<string, unknown>;
    };
    expect(update.data.secretVersion).toBe(2);
    expect(update.data.signingSecrets.map((s) => s.version)).toEqual([2, 1]);
    expect(String(body.secret)).toMatch(/^whsec_/);
    expect(
      Decrypt(update.data.signingSecrets[0], SecretKeys(process.env)),
    ).toBe(body.secret);
    expect(body).not.toHaveProperty("signingSecrets");
  });

  it("refuses to rotate when signing is off, or with a bad grace period", async () => {
    const { doc } = subscriptionWithSecret();
    expect(
      (await call(rotateSecret, { ...doc, signingEnabled: false })).res
        .statusCode,
    ).toBe(409);
    expect(
      (await call(rotateSecret, doc, { body: { graceSeconds: -1 } })).res
        .statusCode,
    ).toBe(400);
    expect(
      (await call(rotateSecret, doc, { body: { graceSeconds: 8 * 24 * 3600 } }))
        .res.statusCode,
    ).toBe(400);
  });

  it("queues a test event for this subscription only", async () => {
    const insert = jest.fn<Fn>(async () => ({}));
    Outbox.store = { Insert: insert } as unknown as OutboxStore;
    const { doc } = subscriptionWithSecret();
    const { res, body } = await call(sendTestEvent, doc);
    expect(res.statusCode).toBe(202);
    const record = insert.mock.calls[0][0] as OutboxRecord;
    expect(record.eventId).toBe(body.eventId);
    expect(record.type).toBe("mzinga.test");
    expect(JSON.parse(record.v2Body)).toMatchObject({
      type: "mzinga.test",
      origin: "apiclient:u1",
      data: { test: true, subscription: { id: "s1", key: "orders-to-erp" } },
    });
    expect(record.destinations).toEqual([
      expect.objectContaining({
        subscriptionId: "s1",
        source: "subscription",
        envelopeVersion: 2,
      }),
    ]);
  });

  it("refuses a test event to a v1 RabbitMQ subscription, and without an outbox", async () => {
    const { doc } = subscriptionWithSecret();
    expect((await call(sendTestEvent, doc)).res.statusCode).toBe(503);
    Outbox.store = { Insert: jest.fn() } as unknown as OutboxStore;
    const v1Rabbit = {
      ...doc,
      targetType: "rabbitmq" as const,
      url: null,
      envelopeVersion: "1",
    };
    expect((await call(sendTestEvent, v1Rabbit)).res.statusCode).toBe(409);
  });

  it("documents the new routes", () => {
    const spec = OpenApiDocument();
    for (const route of eventSubscriptionsEndpoints) {
      const path = route.path
        .replace("/management/v1", "")
        .replace(/:(\w+)/g, "{$1}");
      expect(spec.paths[path]?.[route.method]).toBeDefined();
    }
  });
});
