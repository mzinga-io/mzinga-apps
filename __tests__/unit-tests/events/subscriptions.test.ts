jest.mock("../../../src/components/fields/SigningSecretField", () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock("../../../src/components/fields/DeliveryLogField", () => ({
  __esModule: true,
  default: () => null,
}));
import { describe, expect, it, jest } from "@jest/globals";
import type { FieldBase } from "mzinga/dist/fields/config/types";
import EventSubscriptions from "../../../src/collections/Admin/EventSubscriptions";
import {
  CheckUrlPolicy,
  FromResource,
  IsValidKey,
  MANAGED_WRITE_CONTEXT,
  SlugifyKey,
  ToResource,
} from "../../../src/events/subscriptions/SubscriptionModel";
import type { EventSubscriptionDoc } from "../../../src/events/subscriptions/SubscriptionModel";
import { WebHookRegistry } from "../../../src/hooks/WebHooks";
import { WebHooksSync } from "../../../src/hooks/WebHooksSync";
import { MigrateWebhooks } from "../../../src/scripts/migrateWebhooks";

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

const doc = (
  overrides: Partial<EventSubscriptionDoc> = {},
): EventSubscriptionDoc => ({
  id: "s1",
  key: "orders-to-erp",
  enabled: true,
  collectionSlug: "orders",
  events: ["afterChange", "afterDelete"],
  targetType: "http",
  url: "https://erp.example.com/hook",
  envelopeVersion: "2",
  ...overrides,
});

describe("subscription model", () => {
  it("validates and builds keys", () => {
    expect(IsValidKey("orders-to-erp")).toBe(true);
    expect(IsValidKey("a")).toBe(true);
    expect(IsValidKey("-a")).toBe(false);
    expect(IsValidKey("Orders")).toBe(false);
    expect(IsValidKey("a".repeat(65))).toBe(false);
    expect(SlugifyKey("Webhooks Orders / ERP!")).toBe("webhooks-orders-erp");
    expect(SlugifyKey("!!!")).toBe("subscription");
    expect(SlugifyKey("x".repeat(80))).toHaveLength(64);
  });

  it("maps a document to the API resource and back", () => {
    const resource = ToResource({
      ...doc(),
      signingEnabled: true,
      secretVersion: 2,
    });
    expect(resource).toMatchObject({
      id: "s1",
      key: "orders-to-erp",
      source: "api",
      collection: "orders",
      field: null,
      events: ["afterChange", "afterDelete"],
      target: { type: "http", url: "https://erp.example.com/hook" },
      envelopeVersion: 2,
      enabled: true,
      signing: { enabled: true, secretVersion: 2, rotatedAt: null },
      managedBy: null,
    });
    expect(
      FromResource({
        target: { type: "rabbitmq" },
        envelopeVersion: 1,
        enabled: false,
      }),
    ).toEqual({
      targetType: "rabbitmq",
      url: null,
      envelopeVersion: "1",
      enabled: false,
    });
    expect(
      FromResource({
        collection: "orders",
        signing: { enabled: true },
      } as never),
    ).toEqual({
      collectionSlug: "orders",
      signingEnabled: true,
    });
  });

  it("reads stored documents without a version as v1, and enabled (ES8)", () => {
    expect(
      ToResource(doc({ envelopeVersion: undefined, enabled: undefined })),
    ).toMatchObject({
      envelopeVersion: 1,
      enabled: true,
    });
  });

  it("writes v2 when the resource sends a null version", () => {
    expect(FromResource({ envelopeVersion: null } as never)).toEqual({
      envelopeVersion: "2",
    });
  });

  it.each([
    ["no policy", {}, "http://anything.example.org/x", null],
    [
      "bad scheme",
      {},
      "ftp://x.example.com",
      "URL must start with http:// or https://",
    ],
    ["invalid", {}, "not a url", "URL is not valid"],
    [
      "allowed suffix",
      { HOOKS_ALLOWED_URL_PATTERNS: "*.example.com" },
      "https://erp.example.com/x",
      null,
    ],
    [
      "suffix is not the domain itself",
      { HOOKS_ALLOWED_URL_PATTERNS: "*.example.com" },
      "https://example.com/x",
      'Host "example.com" is not allowed by HOOKS_ALLOWED_URL_PATTERNS',
    ],
    [
      "exact host",
      { HOOKS_ALLOWED_URL_PATTERNS: "erp.example.com, other.example.org" },
      "https://other.example.org",
      null,
    ],
    [
      "https required",
      { HOOKS_REQUIRE_HTTPS: "true" },
      "http://erp.example.com",
      "HTTPS is required (HOOKS_REQUIRE_HTTPS)",
    ],
    [
      "https required, allowed host may use http",
      {
        HOOKS_REQUIRE_HTTPS: "true",
        HOOKS_ALLOWED_URL_PATTERNS: "sync.internal",
      },
      "http://sync.internal/hook",
      null,
    ],
  ])("URL policy (ES6): %s", (_name, env, url, expected) => {
    expect(CheckUrlPolicy(url, env)).toBe(expected);
  });
});

describe("registry with event-subscriptions", () => {
  it("adds one entry per event, with id, key and version", () => {
    const registry = new WebHookRegistry();
    registry.SetSubscriptionDocuments([doc()]);
    expect(registry.Get("HOOKSURL_ORDERS_AFTERCHANGE")).toEqual([
      {
        key: "HOOKSURL_ORDERS_AFTERCHANGE",
        target: { type: "http", url: "https://erp.example.com/hook" },
        source: "subscription",
        envelopeVersion: 2,
        subscriptionId: "s1",
        subscriptionKey: "orders-to-erp",
        signing: false,
      },
    ]);
    expect(registry.Get("HOOKSURL_ORDERS_AFTERDELETE")).toHaveLength(1);
  });

  it("builds field hook keys", () => {
    const registry = new WebHookRegistry();
    registry.SetSubscriptionDocuments([
      doc({
        field: "status",
        events: ["afterChange"],
        targetType: "rabbitmq",
        url: null,
      }),
    ]);
    expect(
      registry.Get("HOOKSURL_ORDERS_FIELD_STATUS_AFTERCHANGE")[0],
    ).toMatchObject({
      target: { type: "rabbitmq" },
    });
  });

  it("skips disabled subscriptions but keeps them for lookups", () => {
    const registry = new WebHookRegistry();
    registry.SetSubscriptionDocuments([doc({ enabled: false })]);
    expect(registry.Get("HOOKSURL_ORDERS_AFTERCHANGE")).toEqual([]);
    expect(registry.GetSubscriptionDocument("s1")?.enabled).toBe(false);
    expect(registry.GetSubscriptionDocument("missing")).toBeUndefined();
  });

  it("never merges a subscription with an env or admin-webhooks one", () => {
    const registry = new WebHookRegistry();
    registry.LoadFromEnv({
      HOOKSURL_ORDERS_AFTERCHANGE: "https://erp.example.com/hook",
      HOOKS_ENVELOPE_VERSION: "2",
    });
    registry.SetSubscriptionDocuments([doc(), doc({ id: "s2", key: "copy" })]);
    expect(
      registry.Get("HOOKSURL_ORDERS_AFTERCHANGE").map((s) => s.source),
    ).toEqual(["env", "subscription", "subscription"]);
    expect(registry.GetEnv()).toHaveLength(1);
  });

  it("skips admin-webhooks rows disabled by the migration", () => {
    const registry = new WebHookRegistry();
    registry.SetDbDocuments([
      {
        id: "w1",
        collectionReference: "orders",
        webhooks: [
          { event: "afterChange", type: "rabbitmq", disabled: true },
          { event: "afterDelete", type: "rabbitmq" },
        ],
      },
    ]);
    expect(registry.Get("HOOKSURL_ORDERS_AFTERCHANGE")).toEqual([]);
    expect(registry.Get("HOOKSURL_ORDERS_AFTERDELETE")).toHaveLength(1);
  });

  it("the sync loads event-subscriptions into the registry", async () => {
    const registry = new WebHookRegistry();
    const sync = new WebHooksSync(registry, {
      collection: "event-subscriptions",
      apply: (r, docs) =>
        r.SetSubscriptionDocuments(docs as EventSubscriptionDoc[]),
      intervalMs: 0,
    });
    const payload = {
      collections: { "event-subscriptions": {} },
      find: jest.fn(async () => ({
        docs: [doc()],
        totalDocs: 1,
        hasNextPage: false,
      })),
      db: {},
    };
    await sync.Start(payload as never);
    expect(registry.Get("HOOKSURL_ORDERS_AFTERCHANGE")).toHaveLength(1);
    await sync.Stop();
  });
});

describe("event-subscriptions collection", () => {
  const field = (name: string) =>
    EventSubscriptions.fields.find(
      (f) => (f as FieldBase).name === name,
    ) as FieldBase & {
      validate: (value: unknown, args: object) => unknown;
      hooks?: { beforeValidate?: ((args: object) => unknown)[] };
      defaultValue?: unknown;
    };
  const payload = {
    collections: {
      orders: { config: { fields: [{ name: "status", type: "text" }] } },
    },
  };

  it("is admin-only and defaults to v2, enabled", () => {
    expect(EventSubscriptions.slug).toBe("event-subscriptions");
    expect(Object.keys(EventSubscriptions.access)).toEqual(
      expect.arrayContaining(["create", "read", "update", "delete"]),
    );
    expect(field("envelopeVersion").defaultValue).toBe("2");
    expect(field("enabled").defaultValue).toBe(true);
  });

  it("generates a key when none is given", () => {
    const key = field("key").hooks.beforeValidate[0]({
      value: "",
      data: { collectionSlug: "orders", events: ["afterChange"] },
    }) as string;
    expect(key).toMatch(/^orders-afterchange-[a-z0-9]{1,6}$/);
    expect(IsValidKey(key)).toBe(true);
    expect(field("key").validate("Bad Key", {})).not.toBe(true);
  });

  it("checks the field and the events", () => {
    const validateField = field("field").validate;
    expect(
      validateField("status", {
        siblingData: { collectionSlug: "orders" },
        payload,
      }),
    ).toBe(true);
    expect(
      validateField("nope", {
        siblingData: { collectionSlug: "orders" },
        payload,
      }),
    ).toBe('"nope" is not a top-level field of orders');
    const validateEvents = field("events").validate;
    expect(validateEvents([], { siblingData: {} })).toBe(
      "Choose at least one event",
    );
    expect(
      validateEvents(["afterChange", "afterDelete"], { siblingData: {} }),
    ).toBe(true);
    expect(
      validateEvents(["afterDelete"], { siblingData: { field: "status" } }),
    ).toMatch(/^With a field, events must be field hooks/);
  });

  it("checks HTTP URLs only for HTTP targets", () => {
    const validateUrl = field("url").validate;
    expect(validateUrl("", { siblingData: { targetType: "rabbitmq" } })).toBe(
      true,
    );
    expect(validateUrl("", { siblingData: { targetType: "http" } })).toBe(
      "URL is required for HTTP targets",
    );
    expect(
      validateUrl("https://erp.example.com", {
        siblingData: { targetType: "http" },
      }),
    ).toBe(true);
  });

  it("protects subscriptions owned by a pipeline (ES4)", () => {
    const beforeChange = EventSubscriptions.hooks.beforeChange[0] as (
      args: object,
    ) => unknown;
    expect(() =>
      beforeChange({
        req: { context: {} },
        originalDoc: { managedBy: "pipeline:p1" },
        data: {},
      }),
    ).toThrow("managed by pipeline:p1");
    const data = { managedBy: "pipeline:x" };
    beforeChange({ req: { context: {} }, data });
    expect(data.managedBy).toBeNull();
    const trusted = { managedBy: "pipeline:p1" };
    beforeChange({
      req: { context: { [MANAGED_WRITE_CONTEXT]: true } },
      originalDoc: { managedBy: "pipeline:p1" },
      data: trusted,
    });
    expect(trusted.managedBy).toBe("pipeline:p1");
  });
});

describe("webhooks:migrate", () => {
  const webhooks = {
    id: "w1",
    friendlyName: "webhooks-orders",
    collectionReference: "orders",
    webhooks: [
      {
        id: "r1",
        event: "afterChange",
        type: "http",
        url: "https://erp.example.com/hook?token=x",
      },
      {
        id: "r2",
        event: "afterDelete",
        type: "http",
        url: "https://erp.example.com/hook?token=x",
      },
      {
        id: "r3",
        event: "afterChange",
        type: "rabbitmq",
        envelopeVersion: "2",
      },
      { id: "r4", event: "afterChange", type: "rabbitmq", disabled: true },
    ],
  };
  const mz = (existingKeys: string[] = []) => ({
    find: jest.fn(
      async ({
        collection,
        where,
      }: {
        collection: string;
        where?: { key: { equals: string } };
      }) =>
        collection === "admin-webhooks"
          ? { docs: [structuredClone(webhooks)] }
          : {
              docs: existingKeys.includes(where.key.equals)
                ? [{ id: "x" }]
                : [],
            },
    ),
    create: jest.fn(async () => ({})),
    update: jest.fn(async () => ({})),
  });

  it("plans one subscription per target, version and field, without writing", async () => {
    const m = mz();
    const plan = await MigrateWebhooks(m, { apply: false });
    expect(plan).toEqual([
      expect.objectContaining({
        key: "webhooks-orders-1",
        events: ["afterChange", "afterDelete"],
        target: "https://erp.example.com/hook",
        envelopeVersion: "1",
        rows: 2,
        status: "create",
      }),
      expect.objectContaining({
        key: "webhooks-orders-2",
        events: ["afterChange"],
        target: "rabbitmq",
        envelopeVersion: "2",
        status: "create",
      }),
    ]);
    expect(m.create).not.toHaveBeenCalled();
    expect(m.update).not.toHaveBeenCalled();
  });

  it("creates the subscriptions and disables the migrated rows", async () => {
    const m = mz(["webhooks-orders-2"]);
    await MigrateWebhooks(m, { apply: true });
    expect(m.create).toHaveBeenCalledTimes(1);
    expect(m.create.mock.calls[0][0]).toMatchObject({
      collection: "event-subscriptions",
      data: {
        key: "webhooks-orders-1",
        collectionSlug: "orders",
        events: ["afterChange", "afterDelete"],
        targetType: "http",
        url: "https://erp.example.com/hook?token=x",
        envelopeVersion: "1",
      },
    });
    const updated = m.update.mock.calls[0][0] as {
      data: { webhooks: { disabled?: boolean }[] };
    };
    expect(updated.data.webhooks.map((r) => Boolean(r.disabled))).toEqual([
      true,
      true,
      true,
      true,
    ]);
  });
});
