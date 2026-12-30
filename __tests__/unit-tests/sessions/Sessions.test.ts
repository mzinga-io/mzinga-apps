import {
  EndSessionAtLogout,
  EndSessionsAfterNewPassword,
  EndSessionsAfterReset,
  ForgetSessions,
  NoteNewPassword,
  OpenSession,
  RenewSession,
  RequireOpenSession,
  SessionDeps,
  SessionEndpoints,
} from "../../../src/sessions/Sessions";
import { DeviceOf, STEP_CONTEXT } from "../../../src/sessions/SessionModel";
import {
  type SessionCollection,
  SessionStore,
} from "../../../src/sessions/SessionStore";

const matches = (doc: any, filter: any): boolean =>
  Object.entries(filter).every(([path, wanted]: [string, any]) => {
    const value =
      path === "tokens.hash"
        ? doc.tokens?.map((token: any) => token.hash)
        : doc[path];
    if (wanted && typeof wanted === "object" && !(wanted instanceof Date)) {
      return Object.entries(wanted).every(([operator, limit]: any) => {
        if (operator === "$exists") return (value !== undefined) === limit;
        if (operator === "$ne") return value !== limit;
        if (operator === "$in") return limit.includes(value);
        if (operator === "$gt") return value > limit;
        throw new Error(operator);
      });
    }
    return Array.isArray(value) ? value.includes(wanted) : value === wanted;
  });

/** The few operations of MongoDB that the store uses. */
const memory = () => {
  let docs: any[] = [];
  const found = (filter: object) => docs.filter((doc) => matches(doc, filter));
  const hashes = () =>
    docs.flatMap((doc) => (doc.tokens || []).map((token: any) => token.hash));
  const duplicate = () => Object.assign(new Error("E11000"), { code: 11000 });
  const change = (doc: any, update: any) => {
    Object.assign(doc, structuredClone(update.$set || {}));
    if (update.$push) {
      if (hashes().includes(update.$push.tokens.hash)) throw duplicate();
      doc.tokens.push(update.$push.tokens);
    }
    if (update.$max && update.$max.expiresAt > doc.expiresAt) {
      doc.expiresAt = update.$max.expiresAt;
    }
    if (update.$pull) {
      const { $lte } = update.$pull.tokens.until;
      doc.tokens = doc.tokens.filter((token: any) => token.until > $lte);
    }
  };
  const collection: SessionCollection = {
    createIndex: async () => undefined,
    insertOne: async (doc) => {
      if (doc.tokens.some(({ hash }) => hashes().includes(hash))) {
        throw duplicate();
      }
      docs.push(structuredClone(doc));
    },
    findOne: async (filter) => structuredClone(found(filter)[0] ?? null),
    find: (filter) => {
      let result = structuredClone(found(filter));
      const cursor = {
        sort: () => {
          result.sort((a, b) => b.seenAt - a.seenAt);
          return cursor;
        },
        skip: (count: number) => {
          result = result.slice(count);
          return cursor;
        },
        limit: (count: number) => {
          result = result.slice(0, count);
          return cursor;
        },
        toArray: async () => result,
      };
      return cursor;
    },
    countDocuments: async (filter) => found(filter).length,
    updateOne: async (filter: any, update, options: any) => {
      let doc = found(filter)[0];
      if (!doc) {
        if (!options?.upsert) return { modifiedCount: 0 };
        doc = { _id: filter._id };
        docs.push(doc);
      }
      change(doc, update);
      return { modifiedCount: 1 };
    },
    updateMany: async (filter, update) => {
      const all = found(filter);
      all.forEach((doc) => change(doc, update));
      return { modifiedCount: all.length };
    },
    deleteMany: async (filter) => {
      docs = docs.filter((doc) => !matches(doc, filter));
    },
  };
  return { collection, all: () => docs };
};

const HOUR = 3_600_000;
let now: number;
let db: ReturnType<typeof memory>;
let audits: any[];
let assistants: any[];
let forgotten: string[];
const original = { ...SessionDeps };
const users = [
  { id: "ada", email: "ada@example.com" },
  { id: "bob", email: "bob@example.com" },
];

beforeEach(() => {
  now = Date.UTC(2027, 0, 10, 9);
  db = memory();
  audits = [];
  assistants = [];
  forgotten = [];
  const store = new SessionStore(
    () => db.collection,
    () => new Date(now),
  );
  SessionDeps.store = () => store;
  SessionDeps.signIns = () =>
    ({ Forget: async (id: string) => forgotten.push(id) }) as any;
});
afterAll(() => Object.assign(SessionDeps, original));

const payload: any = {
  config: { cookiePrefix: "mzinga", csrf: [] },
  collections: { "audit-log": {}, "mcp-assistants": {} },
  find: async ({ collection, where }: any) => {
    if (collection === "users") {
      return { docs: users.filter(({ id }) => where.id.in.includes(id)) };
    }
    const user = where.user?.equals;
    return { docs: assistants.filter((a) => !user || a.user === user) };
  },
  create: async ({ data }: any) => {
    audits.push(data);
    return data;
  },
  delete: async ({ id }: any) => {
    assistants = assistants.filter((a) => a.id !== id);
  },
};
let serial = 0;
const jwt = (user: string, lifeMs = 2 * HOUR, more: object = {}) =>
  [
    { alg: "HS256" },
    { id: user, iat: now / 1000, exp: (now + lifeMs) / 1000, ...more },
    ++serial,
  ]
    .map((part) => Buffer.from(JSON.stringify(part)).toString("base64url"))
    .join(".");
const CHROME =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36";
const requestOf = (
  user: string | null,
  authorization?: string,
  more: any = {},
): any => {
  const { headers, roles = ["editor"], strategy = "local-jwt", ...rest } = more;
  const all: any = { "user-agent": CHROME, authorization, ...headers };
  return {
    payload,
    ip: "192.0.2.1",
    context: {},
    query: {},
    params: {},
    headers: all,
    get: (name: string) => all[name.toLowerCase()],
    user: user && { id: user, collection: "users", _strategy: strategy, roles },
    ...rest,
  };
};
/** What the gate makes of a request. */
const pass = async (req: any) => {
  const next = jest.fn();
  const res: any = { status: jest.fn(() => res), json: jest.fn(() => res) };
  await RequireOpenSession(req, res, next);
  return { req, res, passed: next.mock.calls.length === 1 };
};
const works = async (user: string, token: string, more?: any) =>
  Boolean((await pass(requestOf(user, `JWT ${token}`, more))).req.user);
const logIn = async (user: string, context: any = {}, more: any = {}) => {
  const token = jwt(user);
  const req = requestOf(null, undefined, { context, ...more });
  await OpenSession({ req, token, user: { id: user } });
  return token;
};
const call = async (
  method: string,
  path: string,
  req: any,
): Promise<{ status: number; body: any }> => {
  await pass(req);
  const answer = { status: 200, body: undefined as any };
  const res: any = {
    set: () => res,
    status: (status: number) => {
      answer.status = status;
      return res;
    },
    json: (body: any) => {
      answer.body = body;
      return res;
    },
  };
  const { handler } = SessionEndpoints.find(
    (e) => e.method === method && e.path === path,
  ) as any;
  await handler(req, res, (error: any) => {
    throw error;
  });
  return answer;
};
const listOf = (user: string, token: string, more: any = {}) =>
  call("get", "/sessions", requestOf(user, `JWT ${token}`, more));
const endAll = (user: string, token: string, body: object, more: any = {}) =>
  call(
    "post",
    "/sessions/end-all",
    requestOf(user, `JWT ${token}`, { body, ...more }),
  );
const endOne = (user: string, token: string, id: string, more: any = {}) =>
  call(
    "post",
    "/sessions/:id/end",
    requestOf(user, `JWT ${token}`, { params: { id }, ...more }),
  );

describe("a session", () => {
  it("tells how, when, with what and from where somebody logged in", async () => {
    const token = await logIn("ada", { [STEP_CONTEXT]: "app" });
    now += 10 * 60_000;
    await works("ada", token, { ip: "192.0.2.9" });
    const { body } = await listOf("ada", token);
    expect(body).toMatchObject({ total: 1, pages: 1, assistants: [] });
    expect(body.sessions).toEqual([
      {
        id: expect.any(String),
        user: users[0],
        method: "password",
        step: "app",
        startedAt: "2027-01-10T09:00:00.000Z",
        lastSeenAt: "2027-01-10T09:10:00.000Z",
        endsAt: "2027-01-10T11:00:00.000Z",
        ip: "192.0.2.1",
        lastIp: "192.0.2.9",
        device: "Chrome on macOS",
        isCurrent: true,
      },
    ]);
  });

  it("stores no token", async () => {
    const token = await logIn("ada");
    const stored = JSON.stringify(db.all());
    expect(stored).not.toContain(token);
    expect(stored).not.toContain(token.split(".")[2]);
  });

  it("begins with the first request for a login from before", async () => {
    const token = jwt("ada");
    expect(await works("ada", token)).toBe(true);
    expect(await works("ada", token)).toBe(true);
    const { sessions } = (await listOf("ada", token)).body;
    expect(sessions).toHaveLength(1);
    expect(sessions[0].method).toBe("unknown");
  });

  it("is one also when many requests come at once", async () => {
    const token = jwt("ada");
    await Promise.all(Array.from({ length: 8 }, () => works("ada", token)));
    expect(db.all()).toHaveLength(1);
  });

  it("is there for an external provider, by cookie or bearer token", async () => {
    const token = jwt("ada");
    const byCookie = requestOf("ada", undefined, {
      strategy: "users-oidc",
      headers: { cookie: `a=b; idp_token=${token}` },
    });
    const byBearer = requestOf("ada", `Bearer ${token}`, {
      strategy: "users-oidc-bearer",
    });
    expect((await pass(byCookie)).req.mzingaSession).toBeTruthy();
    expect((await pass(byBearer)).req.mzingaSession).toBe(
      byCookie.mzingaSession,
    );
    expect(db.all()[0].method).toBe("external");
    const opaque = requestOf("ada", "Bearer without-content", {
      strategy: "users-oidc-bearer",
    });
    const { mzingaSession } = (await pass(opaque)).req;
    const { sessions } = (await call("get", "/sessions", opaque)).body;
    const { endsAt } = sessions.find((s: any) => s.id === mzingaSession);
    expect(endsAt).toBeNull();
    await call("post", "/sessions/:id/end", {
      ...opaque,
      params: { id: mzingaSession },
    });
    // A year later it is still known as ended.
    now += 365 * 24 * HOUR;
    const again = requestOf("ada", "Bearer without-content", {
      strategy: "users-oidc-bearer",
    });
    expect((await pass(again)).req.user).toBeNull();
  });

  it("isn't made for API keys, API clients and anonymous requests", async () => {
    const key = requestOf("ada", "users API-Key k", { strategy: "api-key" });
    expect((await pass(key)).req.user).toBeTruthy();
    const client = requestOf(null, "api-clients API-Key k");
    client.user = { id: "c", collection: "api-clients" };
    expect((await pass(client)).req.user).toBeTruthy();
    expect((await pass(requestOf(null))).passed).toBe(true);
    expect(db.all()).toEqual([]);
  });

  it("lets nobody in when it can't be checked", async () => {
    SessionDeps.store = () =>
      ({ Of: async () => Promise.reject(new Error("no database")) }) as any;
    const { passed, res } = await pass(requestOf("ada", `JWT ${jwt("ada")}`));
    expect(passed).toBe(false);
    expect(res.status).toHaveBeenCalledWith(503);
  });
});

describe("a renewed login", () => {
  const renew = async (user: string, old: string) => {
    const token = jwt(user);
    const req = (await pass(requestOf(user, `JWT ${old}`))).req;
    await RenewSession({ req, token });
    return token;
  };

  it("stays the same session, and forgets tokens that are over", async () => {
    let token = await logIn("ada");
    for (let i = 0; i < 5; i++) {
      now += 1.5 * HOUR;
      token = await renew("ada", token);
    }
    const [session, ...others] = db.all();
    expect(others).toEqual([]);
    expect(session.tokens.length).toBeLessThanOrEqual(2);
    expect(session.expiresAt).toEqual(new Date(now + 2 * HOUR));
  });

  it("is over with all its tokens, the older ones too", async () => {
    const first = await logIn("ada");
    now += HOUR;
    const second = await renew("ada", first);
    const other = await logIn("ada");
    const { sessions } = (await listOf("ada", other)).body;
    const { id } = sessions.find((s: any) => !s.isCurrent);
    expect((await endOne("ada", other, id)).status).toBe(200);
    expect(await works("ada", first)).toBe(false);
    expect(await works("ada", second)).toBe(false);
    expect(await works("ada", other)).toBe(true);
  });

  it("can't outlive an end that comes while it is being renewed", async () => {
    const old = await logIn("ada");
    const { req } = await pass(requestOf("ada", `JWT ${old}`));
    await SessionDeps.store(payload).EndAll("ada");
    const token = jwt("ada");
    await RenewSession({ req, token });
    expect(await works("ada", token)).toBe(false);
  });

  it("gives no login that belongs to no session", async () => {
    const old = await logIn("ada");
    const { req } = await pass(requestOf("ada", `JWT ${old}`));
    SessionDeps.store = () =>
      ({ Renew: async () => Promise.reject(new Error("no database")) }) as any;
    const res = { removeHeader: jest.fn() };
    await expect(
      RenewSession({ req, res, token: jwt("ada") }),
    ).rejects.toThrow();
    expect(res.removeHeader).toHaveBeenCalledWith("Set-Cookie");
  });
});

describe("ending sessions", () => {
  it("a logout ends the session, not only the cookie", async () => {
    const token = await logIn("ada");
    const { req } = await pass(requestOf("ada", `JWT ${token}`));
    await EndSessionAtLogout({ req });
    expect(await works("ada", token)).toBe(false);
  });

  it("each person sees and ends only the own ones", async () => {
    const ada = await logIn("ada");
    const bob = await logIn("bob");
    const [{ id }] = (await listOf("bob", bob)).body.sessions;
    const { sessions } = (await listOf("ada", ada)).body;
    expect(sessions.map((s: any) => s.user.id)).toEqual(["ada"]);
    expect((await endOne("ada", ada, id)).status).toBe(404);
    for (const query of [{ user: "bob" }, { everybody: "true" }]) {
      expect((await listOf("ada", ada, { query })).status).toBe(403);
    }
    for (const body of [{ user: "bob" }, { everybody: true }]) {
      expect((await endAll("ada", ada, body)).status).toBe(403);
    }
    expect(await works("bob", bob)).toBe(true);
    expect(audits).toEqual([]);
  });

  it("all others: this one stays, and assistants are disconnected", async () => {
    const [phone, laptop] = [await logIn("ada"), await logIn("ada")];
    const bob = await logIn("bob");
    const before = jwt("ada");
    assistants = [
      { id: "a1", user: "ada", name: "Helper", level: "read" },
      { id: "a2", user: "bob", name: "Other", level: "read" },
    ];
    expect((await listOf("ada", laptop)).body.assistants).toEqual([
      expect.objectContaining({ id: "a1", name: "Helper" }),
    ]);
    now += 2000;
    const { body } = await endAll("ada", laptop, { keepThisOne: true });
    expect(body).toEqual({ sessions: 1, assistants: 1 });
    expect(await works("ada", phone)).toBe(false);
    expect(await works("ada", laptop)).toBe(true);
    // A token that Mzinga never saw, for example from before an upgrade.
    expect(await works("ada", before)).toBe(false);
    expect(await works("bob", bob)).toBe(true);
    expect(forgotten).toEqual(["a1"]);
    expect(assistants.map((a) => a.id)).toEqual(["a2"]);
    expect(await works("ada", await logIn("ada"))).toBe(true);
    expect(audits.at(-1)).toMatchObject({
      action: "all-sessions-ended",
      documentId: "ada",
      administration: false,
    });
  });

  it("administrators see and end those of everybody", async () => {
    const roles = ["admin"];
    const ada = await logIn("ada");
    const bob = await logIn("bob");
    const bobToo = await logIn("bob");
    const all = await listOf("ada", ada, {
      roles,
      query: { everybody: "true" },
    });
    expect(all.body.total).toBe(3);
    const his = await listOf("ada", ada, { roles, query: { user: "bob" } });
    expect(his.body.total).toBe(2);
    const { id } = his.body.sessions[0];
    expect((await endOne("ada", ada, id, { roles })).status).toBe(200);
    expect((await endOne("ada", ada, id, { roles })).status).toBe(404);
    expect(audits.at(-1)).toMatchObject({
      action: "session-ended",
      documentId: "bob",
      administration: true,
    });
    await endAll("ada", ada, { user: "bob" }, { roles });
    expect(await works("bob", bob)).toBe(false);
    expect(await works("bob", bobToo)).toBe(false);
    const again = await logIn("bob");
    now += 2000;
    const unseen = jwt("bob", HOUR, { iat: now / 1000 - 1 });
    const body = { everybody: true, keepThisOne: true };
    expect((await endAll("ada", ada, body, { roles })).status).toBe(200);
    expect(await works("bob", again)).toBe(false);
    expect(await works("bob", unseen)).toBe(false);
    expect(await works("ada", ada, { roles })).toBe(true);
  });

  it("API clients need the role of an administrator and name whom they mean", async () => {
    const bob = await logIn("bob");
    const ask = (roles: string[], body: object) => {
      const req = requestOf(null, "api-clients API-Key k", { body });
      req.user = { id: "c", collection: "api-clients", roles };
      return call("post", "/sessions/end-all", req);
    };
    expect((await ask(["editor"], { user: "bob" })).status).toBe(403);
    expect((await ask(["admin"], {})).status).toBe(400);
    expect(await works("bob", bob)).toBe(true);
    expect((await ask(["admin"], { user: "bob" })).status).toBe(200);
    expect(await works("bob", bob)).toBe(false);
  });

  it("an API key of a user sees no sessions, and nobody does without a login", async () => {
    const key = requestOf("ada", "users API-Key k", { strategy: "api-key" });
    expect((await call("get", "/sessions", key)).status).toBe(403);
    expect((await call("get", "/sessions", requestOf(null))).status).toBe(401);
  });

  it("nothing is left of a deleted person", async () => {
    await logIn("ada");
    await ForgetSessions({ id: "ada", req: { payload } });
    expect(db.all()).toEqual([]);
  });
});

describe("a new password", () => {
  const change = async (req: any, id: string, data: object) => {
    const originalDoc = { id };
    NoteNewPassword({ data, operation: "update", originalDoc, req });
    await EndSessionsAfterNewPassword({ doc: { id }, req });
  };

  it("set by the person ends the others, not the browser in use", async () => {
    const here = jwt("ada");
    const there = jwt("ada");
    const other = jwt("bob");
    await Promise.all([works("ada", there), works("bob", other)]);
    const { req } = await pass(requestOf("ada", `JWT ${here}`));
    await change(req, "ada", { password: "a new one" });
    expect(await works("ada", here)).toBe(true);
    expect(await works("ada", there)).toBe(false);
    expect(await works("bob", other)).toBe(true);
  });

  it("set by somebody else ends all of the person, and none of the other", async () => {
    const mine = jwt("ada");
    const theirs = jwt("bob");
    await works("bob", theirs);
    const { req } = await pass(requestOf("ada", `JWT ${mine}`));
    await change(req, "bob", { password: "a new one" });
    expect(await works("bob", theirs)).toBe(false);
    expect(await works("ada", mine)).toBe(true);
  });

  it("ends a login that has no session yet", async () => {
    const old = jwt("bob");
    now += 5000;
    await change(requestOf("ada"), "bob", { password: "a new one" });
    expect(await works("bob", old)).toBe(false);
    expect(await works("bob", jwt("bob"))).toBe(true);
  });

  it("other changes end nothing", async () => {
    const token = jwt("ada");
    await works("ada", token);
    for (const data of [{ email: "x@example.com" }, { password: "" }]) {
      await change(requestOf("bob"), "ada", data);
    }
    expect(await works("ada", token)).toBe(true);
  });

  it("after a reset only the new login works", async () => {
    const old = jwt("ada");
    await works("ada", old);
    // Signed a moment before the sessions are ended.
    const fresh = jwt("ada");
    now += 1500;
    const cookies = [
      "lng=en; Path=/",
      `mzinga-token=${fresh}; Path=/; HttpOnly`,
    ];
    const req = requestOf(null, undefined, {
      res: { getHeader: () => cookies },
    });
    const user = { id: "ada" };
    await EndSessionsAfterReset({ event: "login", req, user });
    expect(await works("ada", old)).toBe(true);
    await EndSessionsAfterReset({ event: "passwordReset", req, user });
    expect(await works("ada", old)).toBe(false);
    expect(await works("ada", fresh)).toBe(true);
  });

  it("after a reset without an answer in a browser, nothing works", async () => {
    const old = jwt("ada");
    await works("ada", old);
    const user = { id: "ada" };
    await EndSessionsAfterReset({
      event: "passwordReset",
      req: requestOf(null),
      user,
    });
    expect(await works("ada", old)).toBe(false);
  });
});

describe("the name of a device", () => {
  it.each([
    [CHROME, "Chrome on macOS"],
    [`${CHROME} Edg/143.0.0.0`, "Microsoft Edge on macOS"],
    [
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
      "Safari on iPhone",
    ],
    [
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:140.0) Gecko/20100101 Firefox/140.0",
      "Firefox on Windows",
    ],
    ["curl/8.7.1", "curl/8.7.1"],
    ["<script>alert(1)</script>", "Unknown program"],
    [undefined, "Unknown program"],
  ])("%s", (agent, name) => {
    expect(DeviceOf(agent)).toBe(name);
  });
});
