import { generatePasswordSaltHash } from "mzinga/dist/auth/strategies/local/generatePasswordSaltHash";
import {
  AskNewPassword,
  SaveNewPassword,
} from "../../../src/passwords/NewPassword";
import {
  ForgetPasswords,
  NotePassword,
  NotePasswordAfterReset,
  PasswordHistoryDeps,
  RefuseUsedPassword,
} from "../../../src/passwords/PasswordHistory";
import { FakeHistory } from "../../../test-helpers/FakeHistory";

const word = (index: number) => `Correct${index}Horses`;

let account: any;
const records = new Map<string, any>();
const collection = PasswordHistoryDeps.collection;
const req = (payloadAPI = "REST") => ({
  payloadAPI,
  payload: { db: { findOne: async () => account } },
});

/** As core does it: the hook first, then the new hash. */
const change = async (password: unknown, payloadAPI?: string) => {
  try {
    await RefuseUsedPassword({
      data: { password },
      operation: "update",
      originalDoc: { id: "u1" },
      req: req(payloadAPI),
    });
  } catch (error) {
    return (error as any).data[0].message;
  }
  if (password) {
    Object.assign(account, await generatePasswordSaltHash({ password } as any));
  }
  return "changed";
};

beforeEach(async () => {
  records.clear();
  delete process.env.PASSWORD_HISTORY;
  delete process.env.PASSWORD_MAX_AGE_DAYS;
  PasswordHistoryDeps.collection = () => FakeHistory(records);
  account = {
    id: "u1",
    ...(await generatePasswordSaltHash({ password: word(0) } as any)),
  };
});
afterAll(() => {
  PasswordHistoryDeps.collection = collection;
  delete process.env.PASSWORD_HISTORY;
  delete process.env.PASSWORD_MAX_AGE_DAYS;
});

// Many password hashes, which are slow on purpose: over 5 seconds on a busy runner.
jest.setTimeout(30_000);

describe("a password from before", () => {
  it("says why in the message too, for the notification of the form", async () => {
    await expect(
      RefuseUsedPassword({
        data: { password: word(0) },
        operation: "update",
        originalDoc: { id: "u1" },
        req: req(),
      }),
    ).rejects.toMatchObject({
      status: 400,
      message: "Password: Used before. Choose another one.",
      data: [{ field: "password" }],
    });
  });

  it("is refused, the one of today and one from before this rule too", async () => {
    expect(await change(word(0))).toContain("Used before");
    expect(await change(word(1))).toBe("changed");
    expect(await change(word(0))).toContain("Used before");
    expect(await change(word(1))).toContain("Used before");
  });

  it("can come back after as many others", async () => {
    process.env.PASSWORD_HISTORY = "5";
    for (const index of [1, 2, 3, 4]) {
      expect(await change(word(index))).toBe("changed");
    }
    expect(await change(word(0))).toContain("Used before");
    expect(await change(word(5))).toBe("changed");
    expect(await change(word(0))).toBe("changed");
    expect(records.get("u1").used).toHaveLength(5);
  });

  it("follows the setting", async () => {
    process.env.PASSWORD_HISTORY = "1";
    expect(await change(word(0))).toContain("Used before");
    expect(await change(word(1))).toBe("changed");
    expect(await change(word(0))).toBe("changed");
    process.env.PASSWORD_HISTORY = "0";
    expect(await change(word(0))).toBe("changed");
    expect(records.get("u1").used).toBeUndefined();
  });

  it("is kept as a hash only, and once after a refused change", async () => {
    const before = { ...account };
    for (let i = 0; i < 2; i++) {
      await RefuseUsedPassword({
        data: { password: word(1) },
        operation: "update",
        originalDoc: { id: "u1" },
        req: req(),
      });
    }
    expect(records.get("u1")).toEqual({
      _id: "u1",
      used: [{ hash: before.hash, salt: before.salt }],
    });
  });

  it("doesn't concern Mzinga's own changes, but they are kept", async () => {
    expect(await change(word(0), "local")).toBe("changed");
    expect(await change(word(1), "local")).toBe("changed");
    expect(await change(word(0))).toContain("Used before");
  });

  it("doesn't concern other changes and new accounts", async () => {
    expect(await change(undefined)).toBe("changed");
    const data = { password: word(0) };
    expect(
      await RefuseUsedPassword({ data, operation: "create", req: req() }),
    ).toBe(data);
    expect(records.size).toBe(0);
  });

  it("is refused at the login that asks for a new one", async () => {
    await change(word(1));
    const user = { id: "u1", mustChangePassword: true };
    const ask = (newPassword: string) =>
      AskNewPassword({
        user,
        req: { ...req(), body: { password: word(1), newPassword } },
      });
    await expect(ask(word(0))).rejects.toMatchObject({
      status: 401,
      message: expect.stringContaining("Used before"),
      data: { newPassword: { reason: "temporary", rules: { history: 12 } } },
    });
    expect(await ask(word(2))).toBe(user);
  });

  it("is forgotten with the person", async () => {
    await change(word(1));
    await ForgetPasswords({ id: "u1", req: req() });
    expect(records.size).toBe(0);
  });
});

describe("a password that is too old", () => {
  const DAY = 86_400_000;
  const start = new Date("2027-01-01T00:00:00Z").getTime();
  const update = jest.fn();
  const logIn = (body: object = { password: word(0) }, context: object = {}) =>
    AskNewPassword({
      user: { id: "u1" },
      context,
      req: { payload: { ...req().payload, update }, body },
    }).then(
      () => "in",
      (error: any) => error.data.newPassword.reason,
    );
  const after = (days: number) => jest.setSystemTime(start + days * DAY);

  beforeEach(() => {
    update.mockReset();
    jest.useFakeTimers({ now: start, doNotFake: ["nextTick", "setImmediate"] });
    process.env.PASSWORD_MAX_AGE_DAYS = "90";
  });
  afterEach(() => jest.useRealTimers());

  it("counts from its first login on, when nobody knows its age", async () => {
    expect(await logIn()).toBe("in");
    after(89);
    expect(await logIn()).toBe("in");
    after(90);
    expect(await logIn()).toBe("expired");
  });

  it("is never asked for without the setting, but the date is known", async () => {
    delete process.env.PASSWORD_MAX_AGE_DAYS;
    expect(await logIn()).toBe("in");
    after(1000);
    expect(await logIn()).toBe("in");
    process.env.PASSWORD_MAX_AGE_DAYS = "90";
    expect(await logIn()).toBe("expired");
  });

  it("counts anew only when another password is really set", async () => {
    await NotePassword({ doc: { id: "u1" }, req: req() });
    after(90);
    // Another change, or a bulk change that core doesn't use for passwords.
    await RefuseUsedPassword({
      data: { password: word(7) },
      operation: "update",
      originalDoc: { id: "u1" },
      req: req(),
    });
    await NotePassword({ doc: { id: "u1" }, req: req() });
    expect(await logIn()).toBe("expired");
    await change(word(1));
    await NotePasswordAfterReset({
      event: "passwordReset",
      req: req(),
      user: { id: "u1" },
    });
    expect(await logIn({ password: word(1) })).toBe("in");
    after(180);
    expect(await logIn({ password: word(1) })).toBe("expired");
  });

  it("is replaced at the login, and only by one that was checked", async () => {
    await logIn();
    after(90);
    const args = (newPassword: string) => ({
      user: { id: "u1" },
      req: {
        payload: { ...req().payload, update },
        body: { password: word(0), newPassword },
      },
    });
    const bad = args("short");
    await expect(AskNewPassword(bad)).rejects.toThrow("Still needs");
    await SaveNewPassword(bad);
    expect(update).not.toHaveBeenCalled();
    const good = args(word(1));
    await AskNewPassword(good);
    await SaveNewPassword(good);
    expect(update.mock.calls[0][0].data.password).toBe(word(1));
  });

  it("doesn't matter when a logged-in person types it again", async () => {
    await logIn();
    after(90);
    expect(
      await logIn({ password: word(0) }, { mzingaPasswordCheck: true }),
    ).toBe("in");
  });

  it("isn't a matter of accounts without a password", async () => {
    account = { id: "u1" };
    expect(await logIn()).toBe("in");
    expect(records.size).toBe(0);
  });
});
