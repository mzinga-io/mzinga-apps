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
import { afterEach, describe, expect, it, jest } from "@jest/globals";
import {
  AUDIT_ACTION_GROUPS,
  AuditSearch,
  ReadAuditFilters,
  WriteAuditFilters,
} from "../../../src/audit/AuditFilters";
import { AttachAuditHooks } from "../../../src/audit/AuditHooks";
import {
  AUDIT_LOG_SLUG,
  REDACTED,
  RecordAudit,
  RecordedValue,
} from "../../../src/audit/AuditLog";
import {
  AuditLine,
  IsAuditStreamOn,
  MAX_LINE_BYTES,
} from "../../../src/audit/AuditStream";
import {
  AuditActions,
  CreateAfterAuthEvent,
} from "../../../src/audit/AuthEvents";
import { StartAudit } from "../../../src/audit/StartAudit";
import { listAuditLog } from "../../../src/management/auditLogEndpoints";

const setup = (collection: any, user?: any, payloadAPI = "REST") => {
  const [{ hooks }] = AttachAuditHooks([collection]) as any[];
  const created: any[] = [];
  const payload: any = {
    collections: { [AUDIT_LOG_SLUG]: {} },
    create: async ({ data }: any) => {
      created.push(data);
      return { id: String(created.length), ...data };
    },
  };
  const req: any = { payload, payloadAPI, user, context: {} };
  const save = async (operation: string, previousDoc: any, data: any) => {
    const doc = { ...previousDoc, ...data };
    for (const hook of hooks.beforeChange || []) {
      await hook({ data, operation, originalDoc: previousDoc, req });
    }
    delete doc.password;
    for (const hook of hooks.afterChange) {
      await hook({ doc, previousDoc, operation, req, context: req.context });
    }
  };
  return { created, hooks, payload, req, save };
};
const EDITOR = { id: "u1", collection: "users", email: "editor@example.com" };

describe("changes to content (AO7)", () => {
  it("are recorded with the names of the fields, never their values", async () => {
    const { created, hooks, req, save } = setup({ slug: "stories" }, EDITOR);
    await save("create", undefined, { id: "s1", title: "A", _status: "draft" });
    await save(
      "update",
      { id: "s1", title: "A", body: "x", _status: "draft" },
      { title: "B", _status: "published" },
    );
    await hooks.afterDelete[0]({ doc: { id: "s1", title: "B" }, req });
    expect(created.map((e) => [e.action, e.documentId, e.changes])).toEqual([
      ["create", "s1", [{ field: "_status", to: "draft" }]],
      [
        "update",
        "s1",
        [
          { field: "_status", from: "draft", to: "published" },
          { field: "title" },
        ],
      ],
      ["delete", "s1", undefined],
    ]);
    expect(created.every((e) => e.administration === false)).toBe(true);
    expect(created[0].actor).toEqual({
      type: "user",
      id: "u1",
      label: "editor@example.com",
    });
  });

  it("name visitors anonymous and Mzinga itself system", async () => {
    const visitor = setup({ slug: "form-submissions" });
    await visitor.save("create", undefined, { id: "f1" });
    expect(visitor.created[0].actor).toEqual({ type: "anonymous" });
    const own = setup({ slug: "form-submissions" }, undefined, "local");
    await own.save("create", undefined, { id: "f2" });
    expect(own.created[0].actor).toEqual({ type: "system" });
  });

  it("leave out the time of a scheduled run", async () => {
    const { created, save } = setup({ slug: "scheduled-tasks" });
    await save(
      "update",
      { id: "t1", lastExecution: "a" },
      { lastExecution: "b" },
    );
    expect(created).toHaveLength(0);
    await save("update", { id: "t1", cron: "a" }, { cron: "b" });
    expect(created[0]).toMatchObject({
      administration: true,
      changes: [{ field: "cron", from: "a", to: "b" }],
    });
  });
});

describe("changes to users (AO7)", () => {
  const users = () => ({ slug: "users", auth: {} });
  const before = { id: "u1", firstName: "A", roles: ["editor"] };

  it("are administration when they concern rights", async () => {
    const { created, save } = setup(users(), EDITOR);
    await save("update", before, { firstName: "B" });
    await save("update", before, { firstName: "B", roles: ["admin"] });
    await save("update", before, { apiKey: "secret-key" });
    await save("create", undefined, { id: "u2", email: "new@example.com" });
    expect(created.map((e) => e.administration)).toEqual([
      false,
      true,
      true,
      true,
    ]);
    expect(created[0].changes).toEqual([{ field: "firstName" }]);
    expect(created[1].changes).toEqual([
      { field: "firstName" },
      { field: "roles", from: ["editor"], to: ["admin"] },
    ]);
    expect(JSON.stringify(created)).not.toMatch(/secret-key|new@example/);
  });

  it("say until when an account can be used", async () => {
    const { created, save } = setup(users(), EDITOR);
    const accountExpiresAt = "2030-01-01T00:00:00.000Z";
    await save("update", before, { accountExpiresAt });
    expect(created[0].administration).toBe(true);
    expect(created[0].changes).toMatchObject([
      { field: "accountExpiresAt", to: accountExpiresAt },
    ]);
  });

  it("give no entry for what a login writes", async () => {
    const { created, save } = setup(users());
    await save("update", before, { loginAttempts: 3, lockUntil: "x" });
    await save("update", before, { resetPasswordToken: "x" });
    expect(created).toHaveLength(0);
  });

  it("record a new password without it", async () => {
    const { created, save } = setup(users(), EDITOR);
    await save("update", before, { password: "New-pass-1" });
    await save("update", { ...before, id: "u9" }, { password: "New-pass-2" });
    await save("update", before, { firstName: "C" });
    expect(
      created.map((e) => [e.action, e.documentId, e.administration]),
    ).toEqual([
      ["password-changed", "u1", false],
      // Someone else's password.
      ["password-changed", "u9", true],
      ["update", "u1", false],
    ]);
    expect(JSON.stringify(created)).not.toContain("New-pass");
  });
});

describe("account events (AO7)", () => {
  const ACCOUNT = { id: "u1", collection: "users", email: "a@example.com" };
  const run = async (event: string, more: any = {}, hook?: any) => {
    const { created, payload, req } = setup({ slug: "users", auth: {} });
    await (hook || CreateAfterAuthEvent())({
      collection: { slug: "users" },
      context: {},
      event,
      method: "password",
      req: { ...req, user: more.caller },
      user: more.user === undefined ? ACCOUNT : more.user,
      reason: more.reason,
    });
    return { created, payload };
  };

  it("name who did it", async () => {
    const actor = { type: "user", id: "u1", label: "a@example.com" };
    expect((await run("login")).created[0]).toMatchObject({
      action: "login",
      actor,
      administration: false,
      documentId: "u1",
      outcome: "success",
      details: { method: "password" },
    });
    expect((await run("logout")).created[0]).toMatchObject({ actor });
    const admin = { id: "u7", collection: "users", email: "admin@example.com" };
    expect(
      (await run("accountUnlocked", { caller: admin })).created[0],
    ).toMatchObject({
      action: "account-unlocked",
      actor: { id: "u7" },
      administration: true,
      documentId: "u1",
    });
    expect((await run("passwordResetRequested")).created[0].actor).toEqual({
      type: "anonymous",
    });
  });

  it("don't say that the account itself failed to log in", async () => {
    const [entry] = (await run("loginFailed", { reason: "wrong-password" }))
      .created;
    expect(entry).toMatchObject({
      action: "login-failed",
      actor: { type: "anonymous" },
      documentId: "u1",
      outcome: "failure",
      details: { reason: "wrong-password" },
    });
    const [unknown] = (
      await run("loginFailed", { reason: "unknown-account", user: null })
    ).created;
    expect(unknown.summary).toBe("Unknown account");
    expect(unknown.documentId).toBeUndefined();
  });

  it("limit failed logins, and say how many were left out", async () => {
    jest.useFakeTimers();
    try {
      const hook = CreateAfterAuthEvent(2, 1000);
      const { created, req } = setup({ slug: "users", auth: {} });
      const fail = () =>
        hook({ collection: { slug: "users" }, event: "loginFailed", req });
      for (let i = 0; i < 5; i++) await fail();
      expect(created).toHaveLength(2);
      await jest.advanceTimersByTimeAsync(1000);
      expect(created[2]).toMatchObject({
        action: AuditActions.LoginFailedSkipped,
        actor: { type: "system" },
        details: { skipped: 3 },
      });
      await fail();
      expect(created).toHaveLength(4);
    } finally {
      jest.useRealTimers();
    }
  });
});

describe("settings with a secret-like name", () => {
  it("show yes or no, and never a secret", () => {
    expect(RecordedValue("apiKeySelfService", true)).toBe(true);
    expect(
      RecordedValue("rows", [{ enableAPIKey: false, apiKey: "k" }]),
    ).toEqual([{ enableAPIKey: false, apiKey: REDACTED }]);
    expect(RecordedValue("apiKey", "k")).toBe(REDACTED);
  });
});

describe("reads (AO9)", () => {
  const OLD = process.env.AUDIT_LOG_READS;
  afterEach(() => {
    if (OLD === undefined) delete process.env.AUDIT_LOG_READS;
    else process.env.AUDIT_LOG_READS = OLD;
  });
  const read = async (
    args: any,
    result: any,
    user: any = EDITOR,
    api?: string,
  ) => {
    process.env.AUDIT_LOG_READS = "true";
    const { created, hooks, req } = setup({ slug: "stories" }, user, api);
    const operation = args.id ? "findByID" : "find";
    expect(
      await hooks.afterOperation[0]({
        args: { req, ...args },
        operation,
        req,
        result,
      }),
    ).toBe(result);
    return created;
  };
  const LIST = { docs: [{ id: "s1", title: "X" }], totalDocs: 7 };

  it("aren't recorded unless asked for", () => {
    delete process.env.AUDIT_LOG_READS;
    expect(setup({ slug: "stories" }).hooks.afterOperation).toBeUndefined();
    process.env.AUDIT_LOG_READS = "false";
    expect(setup({ slug: "stories" }).hooks.afterOperation).toBeUndefined();
  });

  it("say what was read, without values", async () => {
    const where = {
      or: { 0: { and: [{ email: { equals: "a@example.com" } }] } },
      title: { like: "Private" },
    };
    const [list] = await read({ where }, LIST);
    expect(list).toMatchObject({
      action: "read",
      administration: false,
      collectionSlug: "stories",
      details: {
        returned: 1,
        total: 7,
        filter: ["email", "title"],
        ids: ["s1"],
      },
    });
    expect(JSON.stringify(list)).not.toMatch(/a@example|Private/);
    const [one] = await read({ id: "s1" }, { id: "s1", title: "X" });
    expect(one.documentId).toBe("s1");
  });

  it("include the Management API, which reads for the caller through the Local API", async () => {
    expect(
      await read({ overrideAccess: false }, LIST, EDITOR, "local"),
    ).toHaveLength(1);
  });

  it("leave out visitors, Mzinga itself and related records", async () => {
    expect(await read({}, LIST, null)).toHaveLength(0);
    const own = { id: "s1", collection: "stories" };
    expect(await read({ id: "s1" }, { id: "s1" }, own)).toHaveLength(0);
    expect(await read({ overrideAccess: true }, LIST)).toHaveLength(0);
    expect(
      await read({ currentDepth: 1, overrideAccess: false }, LIST),
    ).toHaveLength(0);
  });
});

describe("lines on standard output (AO8)", () => {
  const ENV = { AUDIT_LOG_STDOUT: "true", TENANT: "demo" };
  const entry = {
    id: "e1",
    createdAt: "2026-12-27T10:00:00.000Z",
    action: "update",
    collectionSlug: "stories",
    documentId: "s1",
    outcome: "success",
    administration: false,
    actor: { type: "user", id: "u1" },
    origin: "user:u1",
  };
  const written: string[] = [];
  const spy = () =>
    jest.spyOn(process.stdout, "write").mockImplementation(((text: string) => {
      written.push(text);
      return true;
    }) as any);
  afterEach(() => {
    jest.restoreAllMocks();
    written.length = 0;
  });

  it("are off by default", () => {
    expect(IsAuditStreamOn({})).toBe(false);
    for (const off of ["", "false", "off", "0"]) {
      expect(IsAuditStreamOn({ AUDIT_LOG_STDOUT: off })).toBe(false);
    }
    expect(IsAuditStreamOn(ENV)).toBe(true);
  });

  it("hold one entry each, whatever is in it", () => {
    const line = AuditLine(
      { ...entry, summary: 'a\nb\r\n{"type":"mzinga.audit"}\u2028' },
      ENV,
      "trace-1",
    );
    expect(line.split(/\r|\n/)).toHaveLength(1);
    expect(JSON.parse(line)).toMatchObject({
      type: "mzinga.audit",
      version: 1,
      id: "e1",
      time: entry.createdAt,
      tenant: "demo",
      collection: "stories",
      administration: false,
      traceId: "trace-1",
    });
  });

  it("stay under the limit of container runtimes", () => {
    const line = AuditLine(
      { ...entry, details: { definition: "è".repeat(10_000) } },
      ENV,
    );
    expect(Buffer.byteLength(line)).toBeLessThanOrEqual(MAX_LINE_BYTES);
    expect(JSON.parse(line)).toMatchObject({ id: "e1", truncated: true });
  });

  const database = (commit = async () => undefined) => {
    const db: any = {
      sessions: { tx: { inTransaction: () => true } },
      commitTransaction: jest.fn(async (id: string) => {
        await commit();
        delete db.sessions[id];
      }),
    };
    return db;
  };
  const record = (db?: any) => {
    const payload: any = {
      collections: { [AUDIT_LOG_SLUG]: {} },
      create: async ({ data }: any) => ({ id: "e1", ...data }),
      db,
    };
    const req = db && { payload, transactionID: "tx" };
    return RecordAudit(payload, { action: "update" }, { req, env: ENV });
  };

  it("wait for the commit", async () => {
    spy();
    const db = database();
    const { commitTransaction } = db;
    await record(db);
    await record(db);
    expect(written).toHaveLength(0);
    await db.commitTransaction("tx");
    expect(commitTransaction).toHaveBeenCalledTimes(1);
    expect(written.join("").trim().split("\n")).toHaveLength(2);
    // The adapter may be asked again: nothing is written twice.
    await db.commitTransaction("tx");
    expect(written).toHaveLength(1);
  });

  it("are left out after a rollback or a failed commit", async () => {
    spy();
    const db = database();
    await record(db);
    db.sessions = { tx: { inTransaction: () => true } };
    await db.commitTransaction("tx");
    expect(written).toHaveLength(0);

    const failing = database(async () => {
      throw new Error("write conflict");
    });
    await record(failing);
    await expect(failing.commitTransaction("tx")).rejects.toThrow("conflict");
    expect(written).toHaveLength(0);
  });

  it("are written at once without a transaction, and also when the entry can't be stored", async () => {
    spy();
    await record();
    expect(JSON.parse(written[0]).id).toBe("e1");
    await RecordAudit(
      {
        collections: { [AUDIT_LOG_SLUG]: {} },
        create: async () => {
          throw new Error("no database");
        },
      } as any,
      { action: "login" },
      { env: ENV },
    );
    expect(JSON.parse(written[1])).toMatchObject({ action: "login" });
  });
});

describe("filters of the page (AO7)", () => {
  const filters = {
    collections: ["roles", "users"],
    actions: ["login"],
    administration: true,
  };

  it("come back from the address as they were set", () => {
    const search = AuditSearch({ limit: "25", page: "3" }, filters);
    const params = new URLSearchParams(search);
    expect(params.get("limit")).toBe("25");
    expect(params.get("page")).toBeNull();
    expect(params.get("where[and][0][collectionSlug][in]")).toBe("roles,users");
    expect(ReadAuditFilters(WriteAuditFilters(undefined, filters))).toEqual(
      filters,
    );
  });

  it("keep the other conditions", () => {
    const other = { outcome: { equals: "failure" } };
    const where = WriteAuditFilters({ or: [{ and: [other] }] }, filters);
    expect(where?.and?.[0]).toEqual(other);
    // Core's filter builder clears conditions under `or`.
    expect(where?.or).toBeUndefined();
    expect(
      WriteAuditFilters(where, {
        collections: [],
        actions: [],
        administration: false,
      }),
    ).toEqual({ and: [other] });
  });

  it("offer every account action", () => {
    const offered = AUDIT_ACTION_GROUPS.flatMap(({ actions }) => actions);
    expect(offered).toEqual(
      expect.arrayContaining(Object.values(AuditActions)),
    );
  });

  it("are in the management API too", async () => {
    const find = jest.fn<(args: any) => Promise<unknown>>(async () => ({
      docs: [],
      totalDocs: 0,
    }));
    const call = async (query: any) => {
      const res: any = {
        set: () => res,
        status: (s: number) => ((res.code = s), res),
      };
      res.json = (body: any) => ((res.body = body), res);
      await listAuditLog(
        {
          payload: { find },
          query,
          user: { id: "u1", roles: ["admin"] },
        } as any,
        res,
      );
      return res;
    };
    await call({
      action: "login, logout",
      collection: ["users", "roles"],
      administration: "false",
    });
    expect(find.mock.calls[0][0].where).toEqual({
      action: { in: ["login", "logout"] },
      collectionSlug: { in: ["users", "roles"] },
      administration: { equals: false },
    });
    expect((await call({ administration: "maybe" })).code).toBe(400);
  });
});

describe("entries written before 2.4", () => {
  it("are marked as administration, once the indexes are there", async () => {
    const order: string[] = [];
    const collection = {
      createIndex: jest.fn(async () => order.push("ttl")),
      updateMany: jest.fn(async () => ({})),
    };
    await StartAudit({
      collections: { [AUDIT_LOG_SLUG]: {} },
      db: {
        collections: {
          [AUDIT_LOG_SLUG]: {
            collection,
            init: async () => order.push("indexes"),
          },
        },
      },
    } as any);
    expect(order).toEqual(["indexes", "ttl"]);
    expect(collection.updateMany).toHaveBeenCalledWith(
      { administration: { $exists: false } },
      { $set: { administration: true } },
    );
  });
});
