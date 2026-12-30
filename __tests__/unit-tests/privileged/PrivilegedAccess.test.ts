import { EventEmitter } from "events";
import {
  AttachPrivilegedHooks,
  NoticeOf,
  NotePrivileged,
  PrivilegedCollections,
  RequireConfirmation,
  SendPrivilegedCode,
  TrackPrivileged,
} from "../../../src/privileged/PrivilegedAccess";
import {
  QuestionOf,
  SendQuestion,
} from "../../../src/privileged/PrivilegedModel";
import { IsAdmin } from "../../../src/privileged/PrivilegedSettings";
import { SecondStepDeps } from "../../../src/secondStep/SecondStepCodes";
import { IsRequired } from "../../../src/secondStep/SecondStep";

const SETTING = "PRIVILEGED_IDENTITY_MANAGEMENT_ENABLED";
const ADMIN = {
  id: "a1",
  email: "a@example.com",
  collection: "users",
  roles: ["admin"],
  _strategy: "local-jwt",
};
const original = { ...SecondStepDeps };

let record: any;
let account: any;
let created: any[];
let people: any[];
let sentMails: any[];
let check: jest.Mock;
let failCreate: boolean;

const payload: any = {
  config: { serverURL: "https://backoffice.example.com" },
  collections: { communications: {}, "audit-log": {} },
  db: { findOne: async () => account },
  find: async () => ({ docs: people }),
  create: async (args: any) => {
    if (failCreate && args.collection === "communications") {
      throw new Error("no mail");
    }
    created.push(args);
    return args.data;
  },
  email: Promise.resolve({
    transport: { sendMail: async (mail: any) => sentMails.push(mail) },
  }),
};
const communications = () =>
  created.filter(({ collection }) => collection === "communications");

beforeEach(() => {
  process.env[SETTING] = "true";
  record = { _id: "a1", app: {} };
  account = { id: "a1", hash: "x" };
  created = [];
  sentMails = [];
  failCreate = false;
  people = [{ id: "a1" }, { id: "a2" }];
  check = jest.fn(async (_id: string, code: string) =>
    code === "123456" ? "app" : "wrong",
  );
  SecondStepDeps.canMail = () => true;
  SecondStepDeps.store = () =>
    ({
      Get: async () => record,
      IsLocked: () => false,
      Check: check,
      NewMailCode: async () => "654321",
      ForgetMail: async () => undefined,
    }) as any;
});
afterEach(() => {
  delete process.env[SETTING];
  Object.assign(SecondStepDeps, original);
});

/** Runs `work` as Mzinga does for a request, then closes the answer. */
const during = async (
  { user = ADMIN as any, code = "" },
  work: (req: any) => Promise<unknown>,
) => {
  const req: any = {
    payload,
    user,
    ip: "::ffff:192.0.2.7",
    headers: code ? { "x-mzinga-second-step": code } : {},
  };
  const res: any = new EventEmitter();
  let error: any;
  await new Promise<void>((done) => {
    TrackPrivileged(req, res, () => {
      work(req)
        .catch((e) => {
          error = e;
        })
        .finally(done);
    });
  });
  res.emit("close");
  await new Promise((done) => setImmediate(done));
  return error;
};

const collectionWithHooks = (slug: string) => {
  const collection: any = {
    slug,
    hooks: {},
    ...(slug === "users" ? { auth: {} } : {}),
  };
  AttachPrivilegedHooks([collection]);
  return collection.hooks;
};
const save = async (hooks: any, req: any, args: any) => {
  for (const hook of hooks.beforeOperation || []) {
    await hook({ args: { data: args.data }, operation: args.operation, req });
  }
  for (const hook of hooks.afterChange || []) {
    await hook({ ...args, req });
  }
};

describe("privileged identity management", () => {
  it("changes nothing while it is off", async () => {
    delete process.env[SETTING];
    expect(collectionWithHooks("users")).toEqual({});
    expect(await during({}, () => RequireConfirmation(ADMIN))).toBeUndefined();
    expect(await IsRequired(payload, ["admin"])).toBe(false);
    expect(check).not.toHaveBeenCalled();
  });

  it("makes the second step a must for administrators", async () => {
    expect(await IsRequired(payload, ["admin"])).toBe(true);
    expect(IsAdmin({ roles: [{ id: "admin" }] })).toBe(true);
    expect(IsAdmin({ roles: ["administrator"] })).toBe(false);
    expect(IsAdmin(null)).toBe(false);
  });

  it("covers the administration, not content", () => {
    expect(PrivilegedCollections()).toEqual(
      expect.arrayContaining([
        "users",
        "roles",
        "access-rules",
        "api-clients",
        "customEntities",
        "event-subscriptions",
      ]),
    );
    expect(collectionWithHooks("stories")).toEqual({});
  });

  it("asks for a code, and refuses a wrong one", async () => {
    const without = await during({}, () => RequireConfirmation(ADMIN));
    expect(without.status).toBe(403);
    expect(QuestionOf(without)).toEqual({ needs: "code", methods: ["app"] });
    const wrong = await during({ code: "000000" }, () =>
      RequireConfirmation(ADMIN),
    );
    expect(QuestionOf(wrong)?.needs).toBe("code");
    expect(created[0].data).toMatchObject({
      action: "confirmation-failed",
      outcome: "failure",
    });
  });

  it("asks once for each request, and again for the next", async () => {
    for (const round of [1, 2]) {
      const error = await during({ code: "123456" }, async () => {
        await Promise.all([
          RequireConfirmation(ADMIN),
          RequireConfirmation(ADMIN),
        ]);
        await RequireConfirmation(ADMIN);
      });
      expect(error).toBeUndefined();
      expect(check).toHaveBeenCalledTimes(round);
      expect(check).toHaveBeenCalledWith("a1", "123456", "confirm");
    }
  });

  it.each([
    ["an API client", { id: "c", collection: "api-clients", roles: ["admin"] }],
    ["the key of a user", { ...ADMIN, _strategy: "api-key" }],
    ["an assistant", { ...ADMIN, _strategy: "mcp-assistant" }],
  ])("refuses %s, also with a code", async (_name, user) => {
    const error = await during({ user, code: "123456" }, () =>
      RequireConfirmation(user),
    );
    expect(QuestionOf(error)?.needs).toBe("person");
    expect(check).not.toHaveBeenCalled();
  });

  it("refuses an administrator outside of a request", async () => {
    await expect(RequireConfirmation(ADMIN)).rejects.toMatchObject({
      status: 403,
    });
  });

  it("doesn't ask other roles, visitors or Mzinga itself", async () => {
    const hooks = collectionWithHooks("pipelines");
    for (const user of [
      { ...ADMIN, roles: ["pipelines-admin"] },
      null,
      undefined,
    ]) {
      const error = await during({ user }, (req) =>
        save(hooks, { ...req, user }, { operation: "update", doc: {} }),
      );
      expect(error).toBeUndefined();
    }
    expect(communications()).toHaveLength(0);
  });

  it("sends who has no second step to the setup", async () => {
    record = null;
    const error = await during({}, () => RequireConfirmation(ADMIN));
    expect(QuestionOf(error)).toEqual({ needs: "setup", methods: [] });
  });

  it("asks people of an external provider by email", async () => {
    record = null;
    account = { id: "a1" };
    const error = await during({}, () => RequireConfirmation(ADMIN));
    expect(QuestionOf(error)).toEqual({
      needs: "code",
      methods: ["email"],
      sent: true,
    });
    expect(sentMails).toHaveLength(1);
    expect(sentMails[0].text).toContain("654321");
    expect(sentMails[0].text).toContain("end all your sessions");
  });

  it.each(["users-oidc", "users-oidc-bearer"])(
    "asks them by email also with the random password of Mzinga (%s)",
    async (_strategy) => {
      record = null;
      const user = { ...ADMIN, _strategy };
      const error = await during({ user }, () => RequireConfirmation(user));
      expect(QuestionOf(error)).toEqual({
        needs: "code",
        methods: ["email"],
        sent: true,
      });
      check.mockResolvedValue("email");
      expect(
        await during({ user, code: "654321" }, () => RequireConfirmation(user)),
      ).toBeUndefined();
    },
  );

  it("says what is missing when it can't send them a code", async () => {
    record = null;
    SecondStepDeps.canMail = () => false;
    const user = { ...ADMIN, _strategy: "users-oidc" };
    const error = await during({ user }, () => RequireConfirmation(user));
    expect(QuestionOf(error)).toEqual({ needs: "person", methods: [] });
    expect(error.message).toContain("mail service");
  });

  it("asks before each kind of change, and not for reads", async () => {
    const [first] = collectionWithHooks("roles").beforeOperation;
    for (const operation of ["create", "update", "delete", "restoreVersion"]) {
      const error = await during({}, (req) =>
        first({ args: {}, operation, req }),
      );
      expect(QuestionOf(error)?.needs).toBe("code");
    }
    for (const operation of ["read", "count", "login", "refresh"]) {
      expect(
        await during({}, (req) => first({ args: {}, operation, req })),
      ).toBeUndefined();
    }
  });
});

describe("the message to the administrators", () => {
  it("is one communication for each request, to all who can log in", async () => {
    people.push({ id: "a3", accountExpiresAt: "2020-01-01T00:00:00.000Z" });
    const hooks = collectionWithHooks("users");
    await during({ code: "123456" }, async (req) => {
      await save(hooks, req, {
        operation: "update",
        data: { roles: ["admin"], password: "new-secret" },
        previousDoc: { id: "u1", email: "u@example.com", roles: ["editor"] },
        doc: {
          id: "u1",
          email: "u@example.com",
          roles: ["admin"],
          loginAttempts: 1,
          apiKeyIndex: null,
        },
      });
      await hooks.afterDelete.at(-1)({ doc: { email: "v@example.com" }, req });
    });
    expect(communications()).toHaveLength(1);
    const { data } = communications()[0];
    expect(data.tos.map(({ value }: any) => value)).toEqual(["a1", "a2"]);
    const lines = data.body.map((node: any) => node.children[0].text);
    expect(lines[0]).toContain("a@example.com");
    expect(lines[1]).toBe("• Changed u@example.com in users: roles, password");
    expect(lines[2]).toBe("• Deleted v@example.com in users");
    expect(lines[3]).toContain("192.0.2.7");
    expect(JSON.stringify(data)).not.toMatch(/new-secret|editor/);
  });

  it("waits for the commit, and isn't sent after a rollback", async () => {
    const hooks = collectionWithHooks("roles");
    const session = { inTransaction: () => true };
    const db: any = {
      ...payload.db,
      sessions: { tx: session },
      commitTransaction: async () => undefined,
    };
    const change = async (req: any) =>
      save(
        hooks,
        { ...req, transactionID: "tx", payload: { ...payload, db } },
        { operation: "create", doc: { id: "sales" } },
      );
    await during({ code: "123456" }, change);
    expect(communications()).toHaveLength(0);
    db.sessions.tx = { inTransaction: () => true };
    await during({ code: "123456" }, async (req) => {
      await change(req);
      await db.commitTransaction("tx");
    });
    expect(communications()).toHaveLength(1);
  });

  it("doesn't grow without end, and says when a recovery code was used", () => {
    const { body } = NoticeOf({
      req: { payload, user: ADMIN, headers: {} },
      code: "recovery",
      done: Array.from({ length: 50 }, (_, i) => `Changed ${i}`),
    });
    expect(body).toHaveLength(24);
    expect(JSON.stringify(body)).toContain("and 30 more changes");
    expect(JSON.stringify(body)).toContain("recovery code");
  });

  it("can fail without an effect on the request", async () => {
    failCreate = true;
    const error = await during({ code: "123456" }, async () =>
      NotePrivileged("Restarted Mzinga"),
    );
    expect(error).toBeUndefined();
  });
});

describe("answers", () => {
  const response = () => {
    const res: any = { set: () => res };
    res.status = jest.fn(() => res);
    res.json = jest.fn(() => res);
    return res;
  };

  it("pass the question on, and leave other errors alone", async () => {
    const res = response();
    const error = await during({}, () => RequireConfirmation(ADMIN));
    expect(SendQuestion(res, error)).toBe(true);
    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.json.mock.calls[0][0].errors[0].data.privileged.needs).toBe(
      "code",
    );
    expect(SendQuestion(response(), new Error("other"))).toBe(false);
  });

  it("send a code by email only to who has that way", async () => {
    const res = response();
    await SendPrivilegedCode({ payload, user: ADMIN }, res, jest.fn());
    expect(res.status).toHaveBeenCalledWith(409);
    record = { _id: "a1", app: {}, email: true };
    await SendPrivilegedCode({ payload, user: ADMIN }, response(), jest.fn());
    expect(sentMails).toHaveLength(1);
    const refused = response();
    await SendPrivilegedCode(
      { payload, user: { ...ADMIN, roles: ["editor"] } },
      refused,
      jest.fn(),
    );
    expect(refused.status).toHaveBeenCalledWith(403);
  });
});
