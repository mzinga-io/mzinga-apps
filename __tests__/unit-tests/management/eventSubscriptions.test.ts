import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import type { EventSubscriptionDoc } from "../../../src/events/subscriptions/SubscriptionModel";
import { RESPONSE_EXTRAS_CONTEXT } from "../../../src/events/subscriptions/SubscriptionModel";
import { webHookRegistry } from "../../../src/hooks/WebHooks";
import {
  createEventSubscription,
  deleteEventSubscription,
  eventSubscriptionsEndpoints,
  getEventSubscription,
  getEventTypes,
  listEventSubscriptions,
  patchEventSubscription,
  putEventSubscriptionByKey,
} from "../../../src/management/eventSubscriptionsEndpoints";
import { ETagOf } from "../../../src/management/ManagementApi";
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

type Handler = (req: never, res: never) => Promise<void> | void;

const stored = (
  overrides: Partial<EventSubscriptionDoc> = {},
): EventSubscriptionDoc => ({
  id: "s1",
  key: "orders-to-erp",
  enabled: true,
  collectionSlug: "orders",
  events: ["afterChange"],
  targetType: "http",
  url: "https://erp.example.com/hook",
  envelopeVersion: "2",
  createdAt: "2026-12-14T10:00:00.000Z",
  updatedAt: "2026-12-14T10:00:00.000Z",
  ...overrides,
});

const fakeRes = () => {
  const res = {
    statusCode: 0,
    body: undefined as unknown,
    headers: {} as Record<string, string>,
    status(code: number) {
      res.statusCode = code;
      return res;
    },
    json(body: unknown) {
      res.body = body;
      return res;
    },
    set(name: string, value: string) {
      res.headers[name] = value;
      return res;
    },
    end() {
      return res;
    },
  };
  return res;
};

type Fn = (...args: unknown[]) => Promise<unknown>;

const fakePayload = (docs: EventSubscriptionDoc[] = [stored()]) => ({
  find: jest.fn<Fn>(async (args) => {
    const { where } = args as { where?: { key?: { equals: string } } };
    const key = where?.key?.equals;
    const found = key ? docs.filter((d) => d.key === key) : docs;
    return { docs: found, totalDocs: found.length, hasNextPage: false };
  }),
  findByID: jest.fn<Fn>(async (args) => {
    const doc = docs.find((d) => d.id === (args as { id: string }).id);
    if (!doc) throw Object.assign(new Error("Not Found"), { status: 404 });
    return doc;
  }),
  create: jest.fn<Fn>(async (args) => {
    const { data } = args as { data: Partial<EventSubscriptionDoc> };
    return { ...stored(), id: "new", ...data };
  }),
  update: jest.fn<Fn>(async (args) => {
    const { id, data } = args as {
      id: string;
      data: Partial<EventSubscriptionDoc>;
    };
    return {
      ...docs.find((d) => d.id === id),
      ...data,
      updatedAt: "2026-12-14T11:00:00.000Z",
    };
  }),
  delete: jest.fn<Fn>(async () => ({})),
  config: {
    collections: [
      {
        slug: "orders",
        fields: [{ name: "status", type: "text" }, { type: "ui" }],
      },
    ],
  },
  logger: { error: jest.fn() },
});

const admin = { id: "u1", roles: ["admin"], collection: "api-clients" };

const call = async (
  handler: Handler,
  req: Record<string, unknown> = {},
  payload = fakePayload(),
) => {
  const res = fakeRes();
  await handler(
    {
      user: admin,
      payload,
      query: {},
      params: {},
      headers: {},
      context: {},
      ...req,
    } as never,
    res as never,
  );
  return { res, payload, body: res.body as Record<string, unknown> };
};

describe("management API: event subscriptions", () => {
  beforeEach(() => {
    webHookRegistry.LoadFromEnv({});
  });

  it("requires an admin", async () => {
    expect(
      (await call(listEventSubscriptions, { user: null })).res.statusCode,
    ).toBe(401);
    const { res, body } = await call(listEventSubscriptions, {
      user: { id: "u2", roles: ["editor"] },
    });
    expect(res.statusCode).toBe(403);
    expect(body).toEqual({
      errors: [{ code: "forbidden", message: "The admin role is required" }],
    });
  });

  it("lists subscriptions as resources, with filters", async () => {
    const { res, body, payload } = await call(listEventSubscriptions, {
      query: {
        collection: "orders",
        event: "afterChange",
        enabled: "true",
        limit: "500",
      },
    });
    expect(res.statusCode).toBe(200);
    expect(body.docs).toEqual([
      expect.objectContaining({
        id: "s1",
        key: "orders-to-erp",
        envelopeVersion: 2,
      }),
    ]);
    expect(body.limit).toBe(200);
    expect(payload.find.mock.calls[0][0]).toMatchObject({
      collection: "event-subscriptions",
      where: {
        collectionSlug: { equals: "orders" },
        events: { in: ["afterChange"] },
        enabled: { not_equals: false },
      },
      user: admin,
      overrideAccess: false,
    });
  });

  it("lists env subscriptions read-only, without credentials", async () => {
    webHookRegistry.LoadFromEnv({
      HOOKSURL_ORDERS_AFTERCHANGE:
        "https://user:pw@sync.example.com/hook?token=secret,rabbitmq",
    });
    const { body, payload } = await call(listEventSubscriptions, {
      query: { source: "env" },
    });
    expect(payload.find).not.toHaveBeenCalled();
    expect(body.env).toEqual([
      expect.objectContaining({
        id: "env:HOOKSURL_ORDERS_AFTERCHANGE:1",
        source: "env",
        target: { type: "http", url: "https://sync.example.com/hook" },
      }),
      expect.objectContaining({
        id: "env:HOOKSURL_ORDERS_AFTERCHANGE:2",
        target: { type: "rabbitmq" },
      }),
    ]);
    expect(JSON.stringify(body)).not.toContain("secret");
    expect(
      (await call(listEventSubscriptions, { query: { source: "x" } })).res
        .statusCode,
    ).toBe(400);
  });

  it("reads one with an ETag, 404 otherwise", async () => {
    const { res, body } = await call(getEventSubscription, {
      params: { id: "s1" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers.ETag).toBe(ETagOf(stored()));
    expect(body.target).toEqual({
      type: "http",
      url: "https://erp.example.com/hook",
    });
    expect(
      (await call(getEventSubscription, { params: { id: "nope" } })).res
        .statusCode,
    ).toBe(404);
  });

  it("creates with v2 and enabled by default, and returns extras left by hooks", async () => {
    const payload = fakePayload();
    payload.create.mockImplementationOnce(async (args) => {
      const { data, context } = args as {
        data: object;
        context: Record<string, unknown>;
      };
      context[RESPONSE_EXTRAS_CONTEXT] = { secret: "whsec_x" };
      return { ...stored(), id: "new", ...data };
    });
    const { res, body } = await call(
      createEventSubscription,
      {
        body: {
          collection: "orders",
          events: ["afterChange"],
          target: { type: "rabbitmq" },
        },
      },
      payload,
    );
    expect(res.statusCode).toBe(201);
    expect(payload.create.mock.calls[0][0]).toMatchObject({
      data: {
        collectionSlug: "orders",
        events: ["afterChange"],
        targetType: "rabbitmq",
        url: null,
        enabled: true,
        envelopeVersion: "2",
        field: null,
      },
      overrideAccess: false,
    });
    expect(body.secret).toBe("whsec_x");
  });

  it("creates with v1 when the body asks for it", async () => {
    const { res, payload } = await call(createEventSubscription, {
      body: {
        collection: "orders",
        events: ["afterChange"],
        target: { type: "rabbitmq" },
        envelopeVersion: 1,
      },
    });
    expect(res.statusCode).toBe(201);
    expect(payload.create.mock.calls[0][0]).toMatchObject({
      data: { envelopeVersion: "1" },
    });
  });

  it.each([
    [
      { collection: "orders", colection: "typo" },
      "Unknown field(s): colection",
    ],
    [{ target: { type: "kafka" } }, 'target.type must be "http" or "rabbitmq"'],
    [{ envelopeVersion: 3 }, "envelopeVersion must be 1 or 2"],
    [[1, 2], "The body must be a JSON object"],
  ])("rejects invalid bodies: %j", async (body, message) => {
    const { res, body: response } = await call(createEventSubscription, {
      body,
    });
    expect(res.statusCode).toBe(400);
    expect(
      (response as { errors: { message: string }[] }).errors[0].message,
    ).toBe(message);
  });

  it("maps validation errors to paths", async () => {
    const payload = fakePayload();
    payload.create.mockRejectedValueOnce(
      Object.assign(new Error("invalid"), {
        status: 400,
        data: [{ field: "key", message: "Value must be unique" }],
      }),
    );
    const { res, body } = await call(
      createEventSubscription,
      {
        body: {
          key: "orders-to-erp",
          collection: "orders",
          events: ["afterChange"],
          target: { type: "rabbitmq" },
        },
      },
      payload,
    );
    expect(res.statusCode).toBe(400);
    expect(body).toEqual({
      errors: [
        { code: "invalid", message: "Value must be unique", path: "key" },
      ],
    });
  });

  it("PUT by key creates, then replaces with defaults for omitted fields", async () => {
    const created = await call(putEventSubscriptionByKey, {
      params: { key: "new-key" },
      body: {
        collection: "orders",
        events: ["afterChange"],
        target: { type: "rabbitmq" },
      },
    });
    expect(created.res.statusCode).toBe(201);
    expect(created.payload.create.mock.calls[0][0]).toMatchObject({
      data: { key: "new-key" },
    });

    const replaced = await call(putEventSubscriptionByKey, {
      params: { key: "orders-to-erp" },
      body: {
        collection: "orders",
        events: ["afterDelete"],
        target: { type: "rabbitmq" },
      },
    });
    expect(replaced.res.statusCode).toBe(200);
    expect(replaced.payload.update.mock.calls[0][0]).toMatchObject({
      id: "s1",
      data: {
        key: "orders-to-erp",
        events: ["afterDelete"],
        description: null,
        field: null,
        enabled: true,
        envelopeVersion: "2",
      },
    });
  });

  it("PUT by key rejects a different key in the body", async () => {
    const { res } = await call(putEventSubscriptionByKey, {
      params: { key: "a" },
      body: { key: "b" },
    });
    expect(res.statusCode).toBe(400);
  });

  it("honours If-Match", async () => {
    const stale = await call(patchEventSubscription, {
      params: { id: "s1" },
      headers: { "if-match": '"s1-0"' },
      body: { enabled: false },
    });
    expect(stale.res.statusCode).toBe(412);
    expect(stale.payload.update).not.toHaveBeenCalled();

    const fresh = await call(patchEventSubscription, {
      params: { id: "s1" },
      headers: { "if-match": ETagOf(stored()) },
      body: { enabled: false },
    });
    expect(fresh.res.statusCode).toBe(200);
    expect(fresh.payload.update.mock.calls[0][0]).toMatchObject({
      data: { enabled: false },
    });
    expect(fresh.res.headers.ETag).toBe(
      ETagOf({ id: "s1", updatedAt: "2026-12-14T11:00:00.000Z" }),
    );
  });

  it("patches only what is sent", async () => {
    const { payload } = await call(patchEventSubscription, {
      params: { id: "s1" },
      body: { description: "x", id: "ignored", managedBy: "pipeline:x" },
    });
    expect(payload.update.mock.calls[0][0]).toMatchObject({
      data: { description: "x" },
    });
    expect(
      (payload.update.mock.calls[0][0] as { data: object }).data,
    ).not.toHaveProperty("managedBy");
  });

  it("deletes, 404 for unknown ids", async () => {
    const { res, payload } = await call(deleteEventSubscription, {
      params: { id: "s1" },
    });
    expect(res.statusCode).toBe(204);
    expect(payload.delete.mock.calls[0][0]).toMatchObject({
      id: "s1",
      overrideAccess: false,
    });
    expect(
      (await call(deleteEventSubscription, { params: { id: "x" } })).res
        .statusCode,
    ).toBe(404);
  });

  it("maps a forbidden change (pipeline-owned) to 403", async () => {
    const payload = fakePayload();
    payload.update.mockRejectedValueOnce(
      Object.assign(
        new Error(
          "This subscription is managed by pipeline:p1: change it there.",
        ),
        { status: 403 },
      ),
    );
    const { res, body } = await call(
      patchEventSubscription,
      { params: { id: "s1" }, body: { enabled: false } },
      payload,
    );
    expect(res.statusCode).toBe(403);
    expect(body).toEqual({
      errors: [
        {
          code: "forbidden",
          message:
            "This subscription is managed by pipeline:p1: change it there.",
        },
      ],
    });
  });

  it("lists event types with fields", async () => {
    const { body } = await call(getEventTypes);
    expect(body.collections).toEqual([
      expect.objectContaining({
        slug: "orders",
        fields: ["status"],
        events: expect.arrayContaining(["afterChange", "afterDelete"]),
        fieldEvents: expect.arrayContaining(["afterChange"]),
      }),
    ]);
  });

  it("registers every route under /management/v1 and documents it", () => {
    const routes = eventSubscriptionsEndpoints.map(
      (e) => `${e.method} ${e.path}`,
    );
    expect(routes).toEqual([
      "get /management/v1/event-subscriptions",
      "post /management/v1/event-subscriptions",
      "put /management/v1/event-subscriptions/by-key/:key",
      "post /management/v1/event-subscriptions/:id/rotate-secret",
      "post /management/v1/event-subscriptions/:id/test",
      "get /management/v1/event-subscriptions/:id",
      "patch /management/v1/event-subscriptions/:id",
      "delete /management/v1/event-subscriptions/:id",
      "get /management/v1/event-types",
    ]);
    const spec = OpenApiDocument();
    for (const route of eventSubscriptionsEndpoints) {
      const path = route.path
        .replace("/management/v1", "")
        .replace(/:(\w+)/g, "{$1}");
      expect(spec.paths[path]?.[route.method]).toBeDefined();
    }
  });
});
