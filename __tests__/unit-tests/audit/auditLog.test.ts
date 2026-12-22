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
import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { ObjectId } from "mongodb";
import {
  ActorOf,
  AUDIT_ACTION_CONTEXT,
  AUDIT_DETAILS_CONTEXT,
  AUDIT_LOG_SLUG,
  AUDIT_WRITE_CONTEXT,
  BuildEntry,
  Diff,
  ExpiresAt,
  RecordAudit,
  REDACTED,
  RetentionDays,
} from "../../../src/audit/AuditLog";
import {
  AttachAuditHooks,
  CreateAfterChange,
  CreateAfterDelete,
} from "../../../src/audit/AuditHooks";
import { ImportAdminOperations, RefId } from "../../../src/audit/StartAudit";
import AuditLog from "../../../src/collections/Admin/AuditLog";
import { EVENT_CONTEXT_KEY } from "../../../src/events/EventContext";
import {
  auditLogEndpoints,
  getAuditEntry,
  listAuditLog,
} from "../../../src/management/auditLogEndpoints";
import { OpenApiDocument } from "../../../src/management/openapi";
import { AccessUtils } from "../../../src/utils/AccessUtils";
import {
  BUILT_IN_ROLES,
  RolesRegistry,
} from "../../../src/utils/RolesRegistry";

type Fn = (...args: unknown[]) => Promise<unknown>;

const fakePayload = () => {
  const created: any[] = [];
  return {
    created,
    collections: { [AUDIT_LOG_SLUG]: {} },
    create: jest.fn<Fn>(async (args: any) => {
      created.push(args);
      return { id: String(created.length), ...args.data };
    }),
  };
};

describe("audit log: values and diffs", () => {
  it("records changed top-level fields, redacts secrets and ignores timestamps", () => {
    const changes = Diff(
      {
        name: "erp",
        key: "old",
        url: "https://a",
        updatedAt: "1",
        signingSecrets: [{ s: 1 }],
      },
      {
        name: "erp",
        key: "new",
        url: "https://b",
        updatedAt: "2",
        signingSecrets: [{ s: 2 }],
      },
    );
    expect(changes).toEqual([
      { field: "key", from: REDACTED, to: REDACTED },
      { field: "signingSecrets", from: REDACTED, to: REDACTED },
      { field: "url", from: "https://a", to: "https://b" },
    ]);
  });

  it("redacts secret keys inside objects and compares relations by id", () => {
    const before = {
      roles: [{ id: "admin", createdAt: "x", label: "Admin" }],
      target: { url: "u", token: "t1" },
    };
    const after = { roles: ["admin"], target: { url: "u", token: "t2" } };
    expect(Diff(before, { ...after, target: before.target })).toEqual([]);
    // A secret that changes inside an object is recorded, redacted.
    expect(Diff(before, after)).toEqual([
      {
        field: "target",
        from: { url: "u", token: REDACTED },
        to: { url: "u", token: REDACTED },
      },
    ]);
  });

  it("limits the diff to the listed fields and truncates long values", () => {
    expect(
      Diff({ roles: ["a"], email: "x" }, { roles: ["b"], email: "y" }, [
        "roles",
      ]),
    ).toEqual([{ field: "roles", from: ["a"], to: ["b"] }]);
    const [change] = Diff({}, { description: "x".repeat(1000) });
    expect(String(change.to).length).toBeLessThan(310);
  });

  it("describes the actor", () => {
    expect(ActorOf(null)).toEqual({ type: "system" });
    expect(
      ActorOf({ id: "u1", email: "a@example.com", collection: "users" }),
    ).toEqual({
      type: "user",
      id: "u1",
      label: "a@example.com",
    });
    expect(
      ActorOf({ id: "c1", name: "erp", collection: "api-clients" }),
    ).toEqual({
      type: "api-client",
      id: "c1",
      label: "erp",
    });
    expect(
      ActorOf({ id: "u2", collection: "users", _strategy: "api-key" }).type,
    ).toBe("api-key");
  });

  it("keeps entries 365 days by default, forever with 0", () => {
    const now = new Date("2026-01-01T00:00:00.000Z");
    expect(RetentionDays({})).toBe(365);
    expect(RetentionDays({ AUDIT_LOG_RETENTION_DAYS: "30" })).toBe(30);
    expect(RetentionDays({ AUDIT_LOG_RETENTION_DAYS: "nope" })).toBe(365);
    expect(ExpiresAt({}, now)).toBe("2027-01-01T00:00:00.000Z");
    expect(ExpiresAt({ AUDIT_LOG_RETENTION_DAYS: "0" }, now)).toBeUndefined();
  });

  it("takes origin and correlation ID from the request", () => {
    const entry = BuildEntry(
      { action: "update", collection: "roles", documentId: 7 },
      {
        req: {
          user: {
            id: "c1",
            name: "erp",
            collection: "api-clients",
            roles: ["admin"],
          },
          context: { [EVENT_CONTEXT_KEY]: { correlationId: "corr-1" } },
        },
        env: { AUDIT_LOG_RETENTION_DAYS: "0" },
      },
    );
    expect(entry).toEqual({
      action: "update",
      collectionSlug: "roles",
      documentId: "7",
      outcome: "success",
      actor: { type: "api-client", id: "c1", label: "erp" },
      origin: "apiclient:erp",
      correlationId: "corr-1",
    });
  });
});

describe("audit log: writing", () => {
  it("writes with the write context, in the change's transaction, without touching the caller's request", async () => {
    const payload = fakePayload();
    const req = {
      user: { id: "u1", collection: "users" },
      context: { a: 1 },
      transactionID: "tx",
    };
    await RecordAudit(
      payload as any,
      { action: "create", collection: "roles", documentId: "r1" },
      { req },
    );
    const args = payload.created[0];
    expect(args.collection).toBe(AUDIT_LOG_SLUG);
    expect(args.overrideAccess).toBe(true);
    expect(args.context).toEqual({ [AUDIT_WRITE_CONTEXT]: true });
    expect(args.req).not.toBe(req);
    expect(args.req.transactionID).toBe("tx");
    args.req.context = { replaced: true };
    expect(req.context).toEqual({ a: 1 });
  });

  it("throws a failed write made inside an open transaction", async () => {
    const payload = fakePayload();
    payload.create.mockImplementationOnce(async () => {
      throw new Error("Unable to acquire IX lock");
    });
    const req = {
      transactionID: "tx",
      payload: { db: { sessions: { tx: { inTransaction: () => true } } } },
    };
    await expect(
      RecordAudit(payload as any, { action: "create" }, { req }),
    ).rejects.toThrow("Unable to acquire IX lock");
  });

  it("only logs a failed write when the request has no open transaction", async () => {
    const payload = fakePayload();
    payload.create.mockImplementation(async () => {
      throw new Error("db down");
    });
    const closed = {
      transactionID: "tx",
      payload: { db: { sessions: { tx: { inTransaction: () => false } } } },
    };
    await expect(
      RecordAudit(payload as any, { action: "x" }, { req: closed }),
    ).resolves.toBeUndefined();
    await expect(
      RecordAudit(payload as any, { action: "x" }, { req: {} }),
    ).resolves.toBeUndefined();
  });

  it("doesn't throw outside a transaction and skips when the collection is missing", async () => {
    const payload = fakePayload();
    payload.create.mockImplementationOnce(async () => {
      throw new Error("db down");
    });
    await expect(
      RecordAudit(payload as any, { action: "x" }),
    ).resolves.toBeUndefined();
    await expect(
      RecordAudit({ collections: {} } as any, { action: "x" }),
    ).resolves.toBeUndefined();
  });
});

describe("audit log: hooks on administration collections", () => {
  const reqWith = (payload: any, context: Record<string, unknown> = {}) => ({
    payload,
    user: { id: "u1", collection: "users", roles: ["admin"] },
    context,
  });

  it("records creates, updates with changes, and deletes", async () => {
    const payload = fakePayload();
    const afterChange = CreateAfterChange("roles");
    await afterChange({
      operation: "create",
      doc: { id: "r1", label: "Ops" },
      req: reqWith(payload),
    });
    await afterChange({
      operation: "update",
      doc: { id: "r1", label: "Ops" },
      previousDoc: { id: "r1", label: "Ops" },
      req: reqWith(payload),
    });
    await afterChange({
      operation: "update",
      doc: { id: "r1", label: "Ops 2" },
      previousDoc: { id: "r1", label: "Ops" },
      req: reqWith(payload),
    });
    await CreateAfterDelete("roles")({
      id: "r1",
      doc: { id: "r1" },
      req: reqWith(payload),
    });
    expect(
      payload.created.map((c) => [c.data.action, c.data.documentId]),
    ).toEqual([
      ["create", "r1"],
      ["update", "r1"],
      ["delete", "r1"],
    ]);
    expect(payload.created[1].data.changes).toEqual([
      { field: "label", from: "Ops", to: "Ops 2" },
    ]);
  });

  it("uses the action and details named by the caller", async () => {
    const payload = fakePayload();
    await CreateAfterChange("event-subscriptions")({
      operation: "update",
      doc: { id: "s1", secretVersion: 2 },
      previousDoc: { id: "s1", secretVersion: 1 },
      req: reqWith(payload, {
        [AUDIT_ACTION_CONTEXT]: "rotate-secret",
        [AUDIT_DETAILS_CONTEXT]: { graceSeconds: 60 },
      }),
    });
    expect(payload.created[0].data).toMatchObject({
      action: "rotate-secret",
      details: { graceSeconds: 60 },
    });
  });

  it("records only role changes on users", async () => {
    const payload = fakePayload();
    const afterChange = CreateAfterChange("users", ["roles"]);
    await afterChange({
      operation: "update",
      doc: { id: "u2", email: "b", roles: ["editor"] },
      previousDoc: { id: "u2", email: "a", roles: ["editor"] },
      req: reqWith(payload),
    });
    await afterChange({
      operation: "update",
      doc: { id: "u2", roles: ["admin"] },
      previousDoc: { id: "u2", roles: ["editor"] },
      req: reqWith(payload),
    });
    expect(payload.created).toHaveLength(1);
    expect(payload.created[0].data.changes).toEqual([
      { field: "roles", from: ["editor"], to: ["admin"] },
    ]);
  });

  it("attaches once, to administration collections only", () => {
    const collections: any[] = [
      { slug: "roles", hooks: { afterChange: [() => null] } },
      { slug: "stories" },
      { slug: AUDIT_LOG_SLUG },
      { slug: "collections" },
    ];
    AttachAuditHooks(collections);
    AttachAuditHooks(collections);
    expect(collections[0].hooks.afterChange).toHaveLength(2);
    expect(collections[0].hooks.afterDelete).toHaveLength(1);
    expect(collections[1].hooks).toBeUndefined();
    expect(collections[2].hooks).toBeUndefined();
    expect(collections[3].hooks.afterChange).toHaveLength(1);
  });
});

describe("audit of custom entity definitions", () => {
  const setup = () => {
    const [collection] = AttachAuditHooks([
      { slug: "customEntities", fields: [] },
    ] as any[]) as any[];
    const payload = fakePayload();
    const req = { payload, user: { id: "u1", collection: "users" } };
    return { payload, req, hooks: collection.hooks };
  };
  const doc = (fields: any[], extra = {}) => ({
    id: "d1",
    name: "Books",
    slug: "books",
    _status: "published",
    jsonDefinition: { kind: "collection", json: { slug: "books", fields } },
    ...extra,
  });
  const long = Array.from({ length: 40 }, (_, i) => ({
    name: `field${i}`,
    type: "text",
  }));

  it("records what changed inside a definition too long to be recorded whole", async () => {
    const { payload, req, hooks } = setup();
    await hooks.afterChange[0]({
      operation: "update",
      previousDoc: doc(long),
      // Added when the definition is read, not part of the change.
      doc: doc(long.slice(1), {
        applyStatus: "pending",
        restartRequired: false,
      }),
      req,
    });
    const entry = payload.created[0].data;
    expect(entry).toMatchObject({
      action: "update",
      collectionSlug: "customEntities",
      details: {
        definitionChanges: [
          { path: "field0", change: "removed", destructive: true },
        ],
      },
    });
    expect(entry.changes.map((c: any) => c.field)).toEqual(["jsonDefinition"]);
  });

  it("keeps the whole definition when it is deleted", async () => {
    const { payload, req, hooks } = setup();
    await hooks.afterDelete[0]({
      doc: doc(long, { applyStatus: "applied" }),
      id: "d1",
      req,
    });
    expect(payload.created[0].data).toMatchObject({
      action: "delete",
      documentId: "d1",
    });
    expect(payload.created[0].data.details).toEqual({
      definition: {
        name: "Books",
        slug: "books",
        _status: "published",
        jsonDefinition: {
          kind: "collection",
          json: { slug: "books", fields: long },
        },
      },
    });
  });

  it("records a creation and skips writes that change nothing", async () => {
    const { payload, req, hooks } = setup();
    await hooks.afterChange[0]({ operation: "create", doc: doc([]), req });
    await hooks.afterChange[0]({
      operation: "update",
      previousDoc: doc([]),
      doc: doc([], { applyStatus: "applied" }),
      req,
    });
    expect(payload.created.map((c) => c.data.action)).toEqual(["create"]);
  });
});

describe("audit log collection", () => {
  it("has no create, update or delete path", () => {
    const access = AuditLog.access as any;
    expect(access.create()).toBe(false);
    expect(access.update()).toBe(false);
    expect(access.delete()).toBe(false);
    const [beforeChange] = AuditLog.hooks!.beforeChange! as any[];
    expect(() => beforeChange({ operation: "create", context: {} })).toThrow();
    expect(() =>
      beforeChange({
        operation: "update",
        context: { [AUDIT_WRITE_CONTEXT]: true },
      }),
    ).toThrow();
    expect(() =>
      beforeChange({
        operation: "create",
        context: { [AUDIT_WRITE_CONTEXT]: true },
      }),
    ).not.toThrow();
    const [beforeDelete] = AuditLog.hooks!.beforeDelete! as any[];
    expect(() => beforeDelete({})).toThrow();
  });

  it("is readable by admins and auditRead roles", () => {
    RolesRegistry.SetCustomRoles([
      { id: "auditor", auditRead: true },
      { id: "ops" },
    ]);
    const read = (AuditLog.access as any).read;
    expect(read({ req: { user: { roles: ["admin"] } } })).toBe(true);
    expect(read({ req: { user: { roles: [{ id: "auditor" }] } } })).toBe(true);
    expect(read({ req: { user: { roles: ["ops", "editor"] } } })).toBe(false);
    expect(read({ req: {} })).toBe(false);
    expect(AccessUtils.GetAuditReadRoles()).toEqual(["admin", "auditor"]);
    expect(BUILT_IN_ROLES.editor.capabilities.auditRead).toBe(false);
    RolesRegistry.SetCustomRoles([]);
  });

  // Mzinga apps 2.0 has no admin-operations collection: its documents are
  // read straight from MongoDB (M2-1).
  const rawOperationsPayload = (
    docs: Array<Record<string, unknown>> | Error,
  ) => {
    const created: any[] = [];
    const collection = jest.fn<(name: string) => unknown>(() => ({
      find: jest.fn(() => ({
        toArray: async () => {
          if (docs instanceof Error) {
            throw docs;
          }
          return docs;
        },
      })),
    }));
    const payload: any = {
      created,
      collection,
      collections: { [AUDIT_LOG_SLUG]: {} },
      db: { connection: { db: { collection } } },
      find: jest.fn<Fn>(async (args: any) => ({
        totalDocs: created.some(
          (c) => c.data.legacyId === args.where.legacyId.equals,
        )
          ? 1
          : 0,
      })),
      create: jest.fn<Fn>(async (args: any) => {
        created.push(args);
        return args.data;
      }),
    };
    return payload;
  };

  it("copies admin-operations records from MongoDB once", async () => {
    const payload = rawOperationsPayload([
      {
        _id: new ObjectId("64b7f0c2a1b2c3d4e5f60701"),
        operation: "restart-instance",
        user: { relationTo: "users", value: "64b7f0c2a1b2c3d4e5f607aa" },
        createdAt: new Date("2026-12-01T00:00:00.000Z"),
      },
      {
        _id: new ObjectId("64b7f0c2a1b2c3d4e5f60702"),
        operation: "restart-instance",
        createdAt: new Date("2026-12-02T00:00:00.000Z"),
      },
    ]);
    expect(await ImportAdminOperations(payload, {})).toBe(2);
    expect(payload.collection).toHaveBeenCalledWith("admin-operations");
    expect(await ImportAdminOperations(payload, {})).toBe(0);
    expect(payload.created).toHaveLength(2);
    expect(payload.created[0].data).toEqual({
      action: "restart-instance",
      outcome: "success",
      actor: { type: "user", id: "64b7f0c2a1b2c3d4e5f607aa" },
      origin: "user:64b7f0c2a1b2c3d4e5f607aa",
      summary: "Copied from admin-operations",
      details: { recordedAt: "2026-12-01T00:00:00.000Z" },
      legacyId: "64b7f0c2a1b2c3d4e5f60701",
      expiresAt: "2027-12-01T00:00:00.000Z",
    });
    expect(payload.created[1].data).toMatchObject({
      actor: { type: "system" },
      origin: "system",
      legacyId: "64b7f0c2a1b2c3d4e5f60702",
    });
    expect(payload.created[0].context).toEqual({ [AUDIT_WRITE_CONTEXT]: true });
  });

  it("skips records already in the audit log", async () => {
    const payload = rawOperationsPayload([
      {
        _id: new ObjectId("64b7f0c2a1b2c3d4e5f60701"),
        operation: "restart-instance",
      },
    ]);
    payload.find.mockImplementation(async () => ({ totalDocs: 1 }));
    expect(await ImportAdminOperations(payload, {})).toBe(0);
    expect(payload.find).toHaveBeenCalledWith(
      expect.objectContaining({
        collection: AUDIT_LOG_SLUG,
        where: { legacyId: { equals: "64b7f0c2a1b2c3d4e5f60701" } },
      }),
    );
    expect(payload.create).not.toHaveBeenCalled();
  });

  // An ObjectId's `id` getter holds its 12 raw bytes, not the hex id.
  it("uses the hex id of an ObjectId user", async () => {
    const payload = rawOperationsPayload([
      {
        _id: new ObjectId("64b7f0c2a1b2c3d4e5f60701"),
        operation: "restart-instance",
        user: {
          relationTo: "users",
          value: new ObjectId("64b7f0c2a1b2c3d4e5f607aa"),
        },
      },
    ]);
    await ImportAdminOperations(payload, {});
    expect(payload.created[0].data.actor).toEqual({
      type: "user",
      id: "64b7f0c2a1b2c3d4e5f607aa",
    });
  });

  it("reads the id of any raw relationship value", () => {
    const oid = new ObjectId("64b7f0c2a1b2c3d4e5f607aa");
    expect(RefId(oid)).toBe("64b7f0c2a1b2c3d4e5f607aa");
    expect(RefId({ relationTo: "users", value: oid })).toBe(
      "64b7f0c2a1b2c3d4e5f607aa",
    );
    expect(RefId({ relationTo: "users", value: "u1" })).toBe("u1");
    expect(RefId({ _id: oid, email: "a@example.com" })).toBe(
      "64b7f0c2a1b2c3d4e5f607aa",
    );
    expect(RefId({ id: "u2" })).toBe("u2");
    expect(RefId(42)).toBe("42");
    expect(RefId("")).toBeUndefined();
    expect(RefId(null)).toBeUndefined();
    expect(RefId({ relationTo: "users", value: null })).toBeUndefined();
    expect(RefId({})).toBeUndefined();
  });

  it("throws when the admin-operations records can't be read", async () => {
    const payload = rawOperationsPayload(new Error("not authorized"));
    await expect(ImportAdminOperations(payload, {})).rejects.toThrow(
      "not authorized",
    );
    expect(payload.create).not.toHaveBeenCalled();
  });
});

describe("management API: audit log", () => {
  const fakeRes = () => {
    const res: any = {
      statusCode: 0,
      body: undefined,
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
  const entry = {
    id: "a1",
    createdAt: "2026-12-15T10:00:00.000Z",
    action: "update",
    collectionSlug: "roles",
    documentId: "r1",
    outcome: "success",
    actor: { type: "user", id: "u1" },
    origin: "user:u1",
  };
  let payload: any;
  beforeEach(() => {
    payload = {
      find: jest.fn<Fn>(async () => ({
        docs: [entry],
        totalDocs: 1,
        hasNextPage: false,
      })),
      findByID: jest.fn<Fn>(async (args: any) =>
        args.id === "a1" ? entry : null,
      ),
    };
  });
  const call = async (handler: any, req: Record<string, unknown> = {}) => {
    const res = fakeRes();
    await handler(
      {
        user: { id: "u1", roles: ["admin"] },
        payload,
        query: {},
        params: {},
        ...req,
      },
      res,
    );
    return res;
  };

  it("lists newest first with filters", async () => {
    const res = await call(listAuditLog, {
      query: {
        action: "update",
        actor: "u1",
        outcome: "success",
        since: "2026-12-01",
        limit: "10",
      },
    });
    expect(res.statusCode).toBe(200);
    expect(res.body.docs[0]).toMatchObject({
      id: "a1",
      time: entry.createdAt,
      action: "update",
      changes: [],
    });
    const args = payload.find.mock.calls[0][0];
    expect(args).toMatchObject({
      collection: AUDIT_LOG_SLUG,
      sort: "-createdAt",
      limit: 10,
      overrideAccess: false,
    });
    expect(args.where).toEqual({
      action: { equals: "update" },
      "actor.id": { equals: "u1" },
      outcome: { equals: "success" },
      createdAt: { greater_than_equal: "2026-12-01T00:00:00.000Z" },
    });
  });

  it("rejects bad filters", async () => {
    expect(
      (await call(listAuditLog, { query: { outcome: "maybe" } })).statusCode,
    ).toBe(400);
    expect(
      (await call(listAuditLog, { query: { since: "yesterday" } })).statusCode,
    ).toBe(400);
  });

  it("allows admins and auditRead roles only", async () => {
    expect((await call(listAuditLog, { user: undefined })).statusCode).toBe(
      401,
    );
    expect(
      (await call(listAuditLog, { user: { id: "u2", roles: ["editor"] } }))
        .statusCode,
    ).toBe(403);
    RolesRegistry.SetCustomRoles([{ id: "auditor", auditRead: true }]);
    expect(
      (await call(listAuditLog, { user: { id: "u3", roles: ["auditor"] } }))
        .statusCode,
    ).toBe(200);
    RolesRegistry.SetCustomRoles([]);
  });

  it("returns one entry or 404", async () => {
    expect((await call(getAuditEntry, { params: { id: "a1" } })).body.id).toBe(
      "a1",
    );
    expect(
      (await call(getAuditEntry, { params: { id: "zz" } })).statusCode,
    ).toBe(404);
  });

  it("registers read-only routes and documents them", () => {
    expect(auditLogEndpoints.map((e) => `${e.method} ${e.path}`)).toEqual([
      "get /management/v1/audit-log",
      "get /management/v1/audit-log/:id",
    ]);
    const paths = OpenApiDocument().paths as Record<
      string,
      Record<string, unknown>
    >;
    expect(Object.keys(paths["/audit-log"])).toEqual(["get"]);
    expect(Object.keys(paths["/audit-log/{id}"])).toEqual(["get"]);
  });
});
