import { generatePasswordSaltHash } from "mzinga/dist/auth/strategies/local/generatePasswordSaltHash";
import { PasswordHistoryDeps } from "../../../src/passwords/PasswordHistory";
import { FakeHistory } from "../../../test-helpers/FakeHistory";
import express from "express";
import type { AddressInfo } from "net";
import { createHash } from "crypto";
import Roles from "../../../src/collections/Roles";
import {
  AskSecondStep,
  ForgetSecondStep,
  SecondStepDeps,
  SecondStepEndpoints,
  SecondStepMutations,
} from "../../../src/secondStep/SecondStep";
import {
  LOCK_MS,
  MAIL_CODE_MS,
  MAX_WRONG_CODES,
  MethodsOf,
  SETUP_MS,
  type SecondStepCollection,
  SecondStepStore,
} from "../../../src/secondStep/SecondStepStore";
import { Base32, TotpAddress, TotpCode } from "../../../src/secondStep/Totp";

const read = (entry: any, path: string) =>
  path.split(".").reduce((value, key) => value?.[key], entry);

/** The few operations of MongoDB that the store uses. */
const memory = () => {
  const entries = new Map<string, any>();
  const matches = (entry: any, filter: any): boolean =>
    Object.entries(filter).every(([path, wanted]: [string, any]) => {
      if (path === "$or") return wanted.some((one: any) => matches(entry, one));
      const value = read(entry, path);
      if (wanted && typeof wanted === "object" && !(wanted instanceof Date)) {
        return Object.entries(wanted).every(([operator, limit]: any) => {
          if (operator === "$exists") return (value !== undefined) === limit;
          if (value === undefined) return false;
          if (operator === "$gt") return value > limit;
          if (operator === "$gte") return value >= limit;
          if (operator === "$lt") return value < limit;
          if (operator === "$lte") return value <= limit;
          throw new Error(operator);
        });
      }
      return Array.isArray(value) ? value.includes(wanted) : value === wanted;
    });
  const collection: SecondStepCollection = {
    findOne: async (filter) => {
      const entry = Array.from(entries.values()).find((one) =>
        matches(one, filter),
      );
      return entry ? structuredClone(entry) : null;
    },
    updateOne: async (filter: any, update: any, options: any) => {
      let entry = Array.from(entries.values()).find((one) =>
        matches(one, filter),
      );
      if (!entry) {
        if (!options?.upsert) return { modifiedCount: 0 };
        entry = { _id: filter._id };
        entries.set(filter._id, entry);
      }
      Object.assign(entry, structuredClone(update.$set || {}));
      Object.keys(update.$unset || {}).forEach((key) => delete entry[key]);
      Object.entries(update.$inc || {}).forEach(([key, by]: any) => {
        entry[key] = (entry[key] || 0) + by;
      });
      Object.entries(update.$pull || {}).forEach(([key, value]: any) => {
        entry[key] = entry[key].filter((one: any) => one !== value);
      });
      return { modifiedCount: 1 };
    },
    findOneAndUpdate: async () => null,
    deleteOne: async (filter: any) => entries.delete(filter._id),
  };
  return { entries, collection };
};

let now: number;
let db: ReturnType<typeof memory>;
let store: SecondStepStore;
const original = { ...SecondStepDeps };

beforeEach(() => {
  now = Date.UTC(2027, 0, 10, 9, 0, 0);
  db = memory();
  store = new SecondStepStore(
    () => db.collection,
    () => ({ PAYLOAD_SECRET: "test-only" }),
    () => new Date(now),
  );
  SecondStepDeps.store = () => store;
  SecondStepDeps.canMail = () => true;
});
afterAll(() => Object.assign(SecondStepDeps, original));

const withApp = async (user = "u1") => {
  const secret = await store.StartApp(user);
  const result: any = await store.Confirm(
    user,
    "app",
    TotpCode(secret, Math.floor(now / 30_000)),
  );
  now += 30_000;
  return {
    secret,
    recoveryCodes: result.recoveryCodes as string[],
    code: () => TotpCode(secret, Math.floor(now / 30_000)),
  };
};
/** Six digits that aren't the right ones. */
const wrongCode = (right: string) => (right === "000000" ? "111111" : "000000");

describe("codes of an app", () => {
  // The values of RFC 6238, appendix B, for SHA-1, with their last 6 digits.
  it.each([
    [59, "287082"],
    [1111111109, "081804"],
    [1111111111, "050471"],
    [1234567890, "005924"],
    [2000000000, "279037"],
    [20000000000, "353130"],
  ])("are those of the standard at %i", (seconds, code) => {
    const secret = Base32(Buffer.from("12345678901234567890"));
    expect(secret).toBe("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ");
    expect(TotpCode(secret, Math.floor(seconds / 30))).toBe(code);
  });

  it("have an address that every app reads", () => {
    const address = new URL(
      TotpAddress("ABC", "Mzinga admin.example.com", "a b@example.com"),
    );
    expect(address.protocol).toBe("otpauth:");
    expect(address.searchParams.get("secret")).toBe("ABC");
    expect(address.searchParams.get("issuer")).toBe("Mzinga admin.example.com");
    expect(address.href).not.toContain("+");
  });
});

describe("the store", () => {
  it("takes a code of the app once, also from the step before", async () => {
    const app = await withApp();
    const code = app.code();
    expect(await store.Check("u1", code)).toBe("app");
    expect(await store.Check("u1", code)).toBe("wrong");
    now += 30_000;
    const last = app.code();
    now += 30_000;
    expect(await store.Check("u1", last)).toBe("app");
    now += 120_000;
    expect(await store.Check("u1", last)).toBe("wrong");
  });

  it("takes each recovery code once", async () => {
    const { recoveryCodes } = await withApp();
    expect(new Set(recoveryCodes).size).toBe(10);
    const typed = ` ${recoveryCodes[0].toLowerCase().replace("-", " ")} `;
    expect(await store.Check("u1", typed)).toBe("recovery");
    expect(await store.Check("u1", recoveryCodes[0])).toBe("wrong");
    expect((await store.Get("u1"))?.recovery).toHaveLength(9);
  });

  it("locks after five wrong codes, also when they come at once", async () => {
    const app = await withApp();
    const wrong = wrongCode(app.code());
    const results = await Promise.all(
      Array.from({ length: 40 }, () => store.Check("u1", wrong)),
    );
    expect(results.filter((one) => one === "wrong").length).toBeLessThan(
      MAX_WRONG_CODES,
    );
    // The right one doesn't help now.
    expect(await store.Check("u1", app.code())).toBe("locked");
    now += LOCK_MS + 1;
    expect(await store.Check("u1", app.code())).toBe("app");
    expect((await store.Get("u1"))?.wrong).toBeUndefined();
  });

  it("ends the lock of a setup, too", async () => {
    const secret = await store.StartApp("u1");
    const right = () => TotpCode(secret, Math.floor(now / 30_000));
    for (let i = 0; i < MAX_WRONG_CODES; i += 1) {
      await store.Confirm("u1", "app", wrongCode(right()));
    }
    expect(await store.Confirm("u1", "app", right())).toBe("locked");
    now += LOCK_MS + 1;
    const again = await store.StartApp("u1");
    expect(
      await store.Confirm(
        "u1",
        "app",
        TotpCode(again, Math.floor(now / 30_000)),
      ),
    ).toHaveProperty("recoveryCodes");
  });

  it("forgets an app that isn't confirmed in time", async () => {
    const secret = await store.StartApp("u1");
    expect(MethodsOf(await store.Get("u1"))).toEqual([]);
    now += SETUP_MS;
    expect(
      await store.Confirm(
        "u1",
        "app",
        TotpCode(secret, Math.floor(now / 30_000)),
      ),
    ).toBe("wrong");
  });

  it("sends a new code by email only after a pause, ten in an hour", async () => {
    expect(await store.NewMailCode("u1", "login")).toMatch(/^\d{6}$/);
    expect(await store.NewMailCode("u1", "login")).toBeNull();
    for (let i = 1; i < 10; i += 1) {
      now += 31_000;
      expect(await store.NewMailCode("u1", "login")).not.toBeNull();
    }
    now += 31_000;
    expect(await store.NewMailCode("u1", "login")).toBeNull();
    now += 60 * 60_000;
    expect(await store.NewMailCode("u1", "login")).not.toBeNull();
  });

  it("takes a code by email once, in time, for its purpose", async () => {
    const setup = await store.NewMailCode("u1", "setup");
    await store.Confirm("u1", "email", setup);
    const code = await store.NewMailCode("u1", "login");
    expect(await store.Confirm("u1", "email", code)).toBe("wrong");
    expect(await store.Check("u1", code)).toBe("email");
    expect(await store.Check("u1", code)).toBe("wrong");
    now += 60_000;
    const late = await store.NewMailCode("u1", "login");
    now += MAIL_CODE_MS + 1;
    expect(await store.Check("u1", late)).toBe("wrong");
  });

  it("keeps tickets apart by person, kind and use", async () => {
    const ticket = await store.NewTicket("u1", "setup");
    expect(await store.TicketOf("setup", ticket, false)).toBe("u1");
    expect(await store.TicketOf("done", ticket, false)).toBeNull();
    expect(
      await store.TicketOf("setup", ticket.replace("u1", "u2"), false),
    ).toBeNull();
    expect(await store.TicketOf("setup", "nonsense", false)).toBeNull();
    expect(await store.TicketOf("setup", ticket, true)).toBe("u1");
    expect(await store.TicketOf("setup", ticket, true)).toBeNull();
  });

  it("holds nothing that can be read", async () => {
    const app = await withApp();
    const code = await store.NewMailCode("u1", "login");
    const ticket = await store.NewTicket("u1", "setup");
    const kept = JSON.stringify([...db.entries.values()]);
    const plainHash = createHash("sha256").update(code).digest("hex");
    for (const secret of [
      app.secret,
      code,
      plainHash,
      ticket.split(".")[1],
      ...app.recoveryCodes,
      ...app.recoveryCodes.map((one) => one.replace("-", "")),
    ]) {
      expect(kept).not.toContain(`"${secret}"`);
    }
    expect(kept).not.toContain(app.secret);
  });
});

const PASSWORD = "right";
let person: any;
let people: Record<string, any>;
let required: boolean;
let mails: any[];
let audited: any[];
let resets: any[];
let payload: any;

beforeEach(() => {
  required = false;
  mails = [];
  audited = [];
  resets = [];
  people = {
    u1: { id: "u1", email: "one@example.com", hash: "x", roles: ["editor"] },
    ext: { id: "ext", email: "ext@example.com", roles: ["editor"] },
    boss: {
      id: "boss",
      email: "boss@example.com",
      hash: "x",
      roles: ["admin"],
    },
  };
  person = null;
  payload = {
    config: { serverURL: "https://admin.example.com" },
    collections: { roles: {}, "audit-log": {} },
    logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn() },
    find: async () => ({ docs: required ? [{ id: "editor" }] : [] }),
    create: async ({ data }: any) => {
      audited.push(data);
      return data;
    },
    email: { transport: { sendMail: async (mail: any) => mails.push(mail) } },
    db: {
      findOne: async ({ where }: any) =>
        where.id
          ? people[where.id.equals] || null
          : where.resetPasswordToken.equals === "good"
            ? people.u1
            : null,
    },
    login: async ({ data, context }: any) => {
      if (data.password !== PASSWORD) {
        throw Object.assign(new Error("no"), { status: 401 });
      }
      const user = Object.values(people).find((p) => p.email === data.email);
      await AskSecondStep({ req: { payload }, user, context });
      return { token: "a token" };
    },
    resetPassword: async ({ data }: any) => {
      resets.push(data);
      return { user: people.u1, token: "a token" };
    },
  };
});

const logIn = (body: object = {}, headers: object = {}, id = "u1") =>
  AskSecondStep({
    req: { payload, body, headers },
    user: people[id],
    context: {},
  }).then(
    () => "in",
    (error: any) => ({
      status: error.status,
      message: error.message,
      ...error.data?.secondStep,
    }),
  );

describe("the login", () => {
  it("is as before for who has no second step", async () => {
    expect(await logIn()).toBe("in");
    expect(db.entries.size).toBe(0);
  });

  it("asks for a code of the app and takes it", async () => {
    const app = await withApp();
    expect(await logIn()).toMatchObject({
      status: 401,
      needs: "code",
      methods: ["app"],
    });
    expect(mails).toHaveLength(0);
    expect(await logIn({ secondStepCode: app.code() })).toBe("in");
    now += 30_000;
    expect(await logIn({}, { "x-mzinga-second-step": app.code() })).toBe("in");
  });

  it("refuses wrong codes, writes them down and locks", async () => {
    const app = await withApp();
    const secondStepCode = wrongCode(app.code());
    for (let i = 1; i < MAX_WRONG_CODES; i += 1) {
      expect(await logIn({ secondStepCode })).toMatchObject({ needs: "code" });
    }
    expect(await logIn({ secondStepCode })).toMatchObject({ status: 429 });
    expect(await logIn({ secondStepCode: app.code() })).toMatchObject({
      status: 429,
    });
    expect(await logIn()).toMatchObject({ status: 429 });
  });

  it("ignores codes that aren't text", async () => {
    await withApp();
    expect(
      await logIn({ secondStepCode: { $ne: "" }, secondStepTicket: ["x"] }),
    ).toMatchObject({ needs: "code" });
  });

  it("sends the code at once when email is the only way", async () => {
    await store.Confirm("u1", "email", await store.NewMailCode("u1", "setup"));
    expect(await logIn()).toMatchObject({ methods: ["email"], sent: true });
    expect(mails[0].to).toBe("one@example.com");
    // Subjects are shown on locked screens and end up in logs.
    expect(mails[0].subject).not.toMatch(/\d/);
    const secondStepCode = mails[0].text.match(/\d{6}/)[0];
    expect(await logIn({ secondStepCode })).toBe("in");
  });

  it("tells when the code couldn't be sent, and tries again at once", async () => {
    await store.Confirm("u1", "email", await store.NewMailCode("u1", "setup"));
    const { transport } = payload.email;
    const send = transport.sendMail;
    transport.sendMail = async () => {
      throw new Error("down");
    };
    expect(await logIn()).toMatchObject({ status: 503 });
    transport.sendMail = send;
    expect(await logIn()).toMatchObject({ sent: true });
    expect(mails).toHaveLength(1);
  });

  it("doesn't offer email without a mail service", async () => {
    SecondStepDeps.canMail = () => false;
    required = true;
    expect(await logIn()).toMatchObject({ needs: "setup", methods: ["app"] });
  });
});

/** The addresses as core mounts them; `next` is core. */
const ask = async (
  method: string,
  path: string,
  body?: object,
): Promise<{ status: number; body: any }> => {
  const app = express();
  app.use(express.json());
  app.use((req: any, _res, next) => {
    req.payload = payload;
    req.user = person && { ...person, collection: "users" };
    next();
  });
  SecondStepEndpoints.forEach((endpoint) =>
    (app as any)[endpoint.method](endpoint.path, endpoint.handler),
  );
  app.use((_req, res) => {
    res.status(299).json({ from: "core" });
  });
  // As core answers errors.
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  app.use((error: any, _req: any, res: any, _next: any) => {
    res.status(error.status || 500).json({ errors: error.data });
  });
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  try {
    const { port } = server.address() as AddressInfo;
    const response = await fetch(`http://127.0.0.1:${port}${path}`, {
      method,
      headers: { "Content-Type": "application/json" },
      body: body && JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  } finally {
    server.close();
  }
};
const codeFor = (secret: string) => TotpCode(secret, Math.floor(now / 30_000));

describe("a role that needs it", () => {
  it("has the setup done during the login", async () => {
    required = true;
    const { setupTicket, needs } = (await logIn()) as any;
    expect(needs).toBe("setup");
    const started = await ask("POST", "/second-step/start", {
      setupTicket,
      method: "app",
    });
    // Nothing is on yet, and the setup alone is no login.
    expect(await logIn({ secondStepTicket: setupTicket })).toMatchObject({
      needs: "setup",
    });
    const again = (await logIn()) as any;
    const done = await ask("POST", "/second-step/confirm", {
      setupTicket: again.setupTicket,
      method: "app",
      code: codeFor(started.body.secret),
    });
    expect(done.body.recoveryCodes).toHaveLength(10);
    const { secondStepTicket } = done.body;
    expect(await logIn({ secondStepTicket })).toBe("in");
    expect(await logIn({ secondStepTicket })).toMatchObject({ needs: "code" });
  });

  it("can't be turned off by the person", async () => {
    await withApp();
    required = true;
    person = people.u1;
    expect((await ask("POST", "/second-step/off", {})).status).toBe(409);
  });

  it("only that setting of a built-in role can change", async () => {
    const [change] = Roles.hooks.beforeChange as any[];
    const originalDoc = { builtIn: true, label: "Admin", id: "admin" };
    const run = async (data: object) =>
      change({ data, originalDoc, operation: "update", req: {} });
    await expect(
      run({ ...originalDoc, secondStepRequired: true }),
    ).resolves.toMatchObject({ secondStepRequired: true });
    await expect(run({ ...originalDoc, label: "Other" })).rejects.toThrow(
      "Built-in",
    );
  });
});

describe("the own page", () => {
  beforeEach(() => {
    person = people.u1;
  });

  it("needs the password, and a code once it is on", async () => {
    expect(
      (await ask("POST", "/second-step/start", { method: "app" })).status,
    ).toBe(403);
    const { body } = await ask("POST", "/second-step/start", {
      method: "app",
      password: PASSWORD,
    });
    const done = await ask("POST", "/second-step/confirm", {
      setupTicket: body.setupTicket,
      method: "app",
      code: codeFor(body.secret),
    });
    expect(done.body.recoveryCodes).toHaveLength(10);
    // Logged in already: no ticket for a login.
    expect(done.body.secondStepTicket).toBeUndefined();
    now += 30_000;
    for (const path of ["off", "recovery-codes", "start"]) {
      const refused = await ask("POST", `/second-step/${path}`, {
        password: PASSWORD,
        method: "app",
      });
      expect(refused.status).toBe(403);
    }
    const codes = await ask("POST", "/second-step/recovery-codes", {
      password: PASSWORD,
      currentCode: codeFor(body.secret),
    });
    expect(codes.body.recoveryCodes).toHaveLength(10);
    expect(codes.body.recoveryCodes).not.toEqual(done.body.recoveryCodes);
    now += 30_000;
    const off = await ask("POST", "/second-step/off", {
      password: PASSWORD,
      currentCode: codeFor(body.secret),
    });
    expect(off.status).toBe(200);
    expect(await logIn()).toBe("in");
    const written = JSON.stringify(audited);
    expect(written).not.toContain(body.secret);
    expect(written).not.toContain(codes.body.recoveryCodes[0]);
  });

  it("doesn't change an existing second step with a ticket of a login", async () => {
    const setupTicket = await store.NewTicket("u1", "setup");
    await withApp();
    person = null;
    for (const path of ["start", "off", "recovery-codes"]) {
      expect(
        (
          await ask("POST", `/second-step/${path}`, {
            setupTicket,
            method: "app",
          })
        ).status,
      ).toBe(401);
    }
  });

  it("sends a code to who has only email", async () => {
    await store.Confirm("u1", "email", await store.NewMailCode("u1", "setup"));
    const asked = await ask("POST", "/second-step/off", { password: PASSWORD });
    expect(asked.body.errors[0].message).toContain("sent a code");
    const off = await ask("POST", "/second-step/off", {
      password: PASSWORD,
      currentCode: mails[0].text.match(/\d{6}/)[0],
    });
    expect(off.status).toBe(200);
  });

  it("sends there who has only a random password of Mzinga", async () => {
    person = { ...people.u1, _strategy: "users-oidc" };
    expect((await ask("GET", "/second-step")).body.ownPassword).toBe(false);
    const start = { method: "app", password: PASSWORD };
    expect((await ask("POST", "/second-step/start", start)).status).toBe(409);
    // Set up after a login with the password: it can be changed from here too.
    await withApp();
    expect((await ask("GET", "/second-step")).body.ownPassword).toBe(true);
  });

  it("sends who has an external provider there", async () => {
    person = people.ext;
    expect((await ask("GET", "/second-step")).body.ownPassword).toBe(false);
    expect(
      (
        await ask("POST", "/second-step/start", {
          method: "app",
          password: "x",
        })
      ).status,
    ).toBe(409);
  });

  it("is closed for others", async () => {
    person = null;
    expect((await ask("GET", "/second-step")).status).toBe(401);
    person = { ...people.u1, _strategy: "api-key" };
    expect((await ask("GET", "/second-step")).status).toBe(401);
  });
});

describe("an administrator", () => {
  it("turns it off for somebody who lost everything, nobody else can", async () => {
    await withApp();
    person = people.u1;
    expect((await ask("POST", "/boss/second-step/reset")).status).toBe(403);
    person = people.boss;
    expect((await ask("GET", "/u1/second-step")).body.methods).toEqual(["app"]);
    expect((await ask("POST", "/boss/second-step/reset")).status).toBe(409);
    expect((await ask("POST", "/u1/second-step/reset")).status).toBe(200);
    expect(await logIn()).toBe("in");
  });

  it("deletes everything with the person", async () => {
    await withApp();
    await ForgetSecondStep({ id: "u1", req: { payload } });
    expect(db.entries.size).toBe(0);
  });
});

describe("a new password by email", () => {
  const kept = new Map<string, any>();
  beforeEach(() => {
    kept.clear();
    PasswordHistoryDeps.collection = () => FakeHistory(kept);
  });

  const body = { token: "good", password: "Correct4Horses" };

  it("is core's work without a second step", async () => {
    expect((await ask("POST", "/reset-password", body)).body.from).toBe("core");
    expect(
      (await ask("POST", "/reset-password", { ...body, token: "bad" })).body
        .from,
    ).toBe("core");
  });

  it("needs to keep the rules, with and without a second step", async () => {
    const weak = { ...body, password: "short" };
    const core = { args: {}, resolve: jest.fn() };
    payload.Mutation = { fields: { resetPasswordUser: core } };
    const { resetPasswordUser } = SecondStepMutations(null, payload) as any;
    const refused = async () => {
      const answer = await ask("POST", "/reset-password", weak);
      expect(answer.body.from).not.toBe("core");
      expect(answer.status).toBeGreaterThanOrEqual(400);
      await expect(resetPasswordUser.resolve(null, weak)).rejects.toThrow(
        "12+ characters",
      );
    };
    await refused();
    await withApp();
    await refused();
    expect(core.resolve).not.toHaveBeenCalled();
    expect(resets).toHaveLength(0);
  });

  it("can't be one from before, with and without a second step", async () => {
    const core = { args: {}, resolve: jest.fn(async () => ({ token: "t" })) };
    payload.Mutation = { fields: { resetPasswordUser: core } };
    const { resetPasswordUser } = SecondStepMutations(null, payload) as any;
    Object.assign(
      people.u1,
      await generatePasswordSaltHash({ password: body.password } as any),
    );
    for (const prepare of [async () => undefined, withApp]) {
      await prepare();
      expect((await ask("POST", "/reset-password", body)).body.from).not.toBe(
        "core",
      );
      await expect(resetPasswordUser.resolve(null, body)).rejects.toThrow(
        "Used before",
      );
    }
    expect(resets).toHaveLength(0);
    expect(core.resolve).not.toHaveBeenCalled();
    // Another one is fine, and the old one is kept for the next time.
    const other = { ...body, password: "Another5Horses" };
    expect((await ask("POST", "/reset-password", other)).status).toBe(200);
    expect(kept.get("u1").used).toHaveLength(1);
  });

  it("takes only a token that is text", async () => {
    await withApp();
    for (const token of [["good"], { $ne: null }, undefined]) {
      const answer = await ask("POST", "/reset-password", { ...body, token });
      expect(answer.status).toBe(400);
    }
  });

  it("is no login with one", async () => {
    await withApp();
    const { status, body: answer } = await ask("POST", "/reset-password", body);
    expect(status).toBe(200);
    expect(resets).toHaveLength(1);
    expect(JSON.stringify(answer)).not.toContain("a token");
  });

  it("is no login in GraphQL either", async () => {
    const core = { args: {}, resolve: jest.fn(async () => ({ token: "t" })) };
    payload.Mutation = { fields: { resetPasswordUser: core } };
    const { resetPasswordUser } = SecondStepMutations(null, payload) as any;
    expect(await resetPasswordUser.resolve(null, body)).toEqual({ token: "t" });
    await withApp();
    expect(await resetPasswordUser.resolve(null, body)).toMatchObject({
      token: null,
    });
    expect(core.resolve).toHaveBeenCalledTimes(1);
  });
});
