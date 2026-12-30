import {
  KeepOwnExpiry,
  RefuseExpiredLogin,
  RequireLiveAccount,
} from "../../../src/accounts/AccountExpiry";
import { IsExpired } from "../../../src/accounts/AccountExpiryModel";
import Users from "../../../src/collections/Users";

const past = new Date(Date.now() - 1000).toISOString();
const future = new Date(Date.now() + 60_000).toISOString();

describe("expiry of an account", () => {
  it("counts from the moment itself, and an unreadable date counts as over", () => {
    const at = Date.parse("2027-01-01T10:00:00.000Z");
    const account = { accountExpiresAt: "2027-01-01T10:00:00.000Z" };
    expect(IsExpired(account, at - 1)).toBe(false);
    expect(IsExpired(account, at)).toBe(true);
    expect(IsExpired({ accountExpiresAt: "soon" })).toBe(true);
    for (const none of [{}, null, { accountExpiresAt: null }]) {
      expect(IsExpired(none)).toBe(false);
    }
  });

  describe("after any way to log in", () => {
    let stored: any;
    const ask = async (user: any, findOne = async () => stored) => {
      const req: any = { user, payload: { db: { findOne } } };
      const next = jest.fn();
      const res: any = {
        status: jest.fn(() => res),
        json: jest.fn(() => res),
      };
      await RequireLiveAccount(req, res, next);
      return { user: req.user, next: next.mock.calls.length, res };
    };
    const user = (_strategy: string, more: object = {}) => ({
      id: "u1",
      collection: "users",
      _strategy,
      ...more,
    });

    it.each(["local-jwt", "api-key"])(
      "%s: ends at the date and works again with a later one",
      async (strategy) => {
        const now = user(strategy, { accountExpiresAt: past });
        expect(await ask(now)).toMatchObject({ user: null, next: 1 });
        const later = user(strategy, { accountExpiresAt: future });
        expect((await ask(later)).user).toBe(later);
        const never = user(strategy);
        expect((await ask(never)).user).toBe(never);
      },
    );
    it("asks the database when the user may come from a cache", async () => {
      const cached = user("users-oidc-bearer");
      stored = { id: "u1", accountExpiresAt: past };
      expect((await ask(cached)).user).toBeNull();
      stored = { id: "u1", accountExpiresAt: future };
      expect((await ask(cached)).user).toBe(cached);
      stored = null;
      expect((await ask(cached)).user).toBeNull();
    });
    it("lets nobody in when it can't check", async () => {
      const { next, res } = await ask(user("users-oidc"), async () => {
        throw new Error("no database");
      });
      expect(next).toBe(0);
      expect(res.status).toHaveBeenCalledWith(503);
    });
    it("leaves API clients and anonymous requests alone", async () => {
      const client = { id: "c1", collection: "api-clients" };
      expect((await ask(client)).user).toBe(client);
      expect((await ask(undefined)).user).toBeUndefined();
    });
  });

  it("refuses the login with a reason, and records it", async () => {
    const audits: any[] = [];
    const payload = {
      collections: { "audit-log": {} },
      create: async ({ data }: any) => audits.push(data),
    };
    const login = (accountExpiresAt?: string) =>
      RefuseExpiredLogin({
        req: { payload },
        user: { id: "u1", accountExpiresAt },
      });
    expect(await login(future)).toMatchObject({ id: "u1" });
    expect(await login()).toMatchObject({ id: "u1" });
    await expect(login(past)).rejects.toMatchObject({
      status: 403,
      message: expect.stringMatching(/has expired/),
    });
    expect(audits).toEqual([
      expect.objectContaining({ action: "login-failed", outcome: "failure" }),
    ]);
  });

  it("is changed by administrators, but not on their own account", () => {
    const field: any = Users.fields.find(
      (f: any) => f.name === "accountExpiresAt",
    );
    for (const rule of [field.access.create, field.access.update]) {
      expect(rule({ req: { user: { roles: ["admin"] } } })).toBe(true);
      expect(rule({ req: { user: { roles: ["editor"] } } })).toBeFalsy();
      expect(rule({ req: {} })).toBeFalsy();
    }
    const change = (id: string, value: any, before: any = null) =>
      KeepOwnExpiry({
        value,
        originalDoc: { id, accountExpiresAt: before },
        req: { user: { id: "u1", collection: "users" } },
      });
    expect(change("u2", past)).toBe(past);
    expect(() => change("u1", past)).toThrow();
    expect(() => change("u1", null, future)).toThrow();
    // Saving the rest of the own account goes on working.
    expect(change("u1", new Date(future), future)).toEqual(new Date(future));
    expect(change("u1", undefined, future)).toBeUndefined();
    expect(change("u1", null)).toBeNull();
  });
});
