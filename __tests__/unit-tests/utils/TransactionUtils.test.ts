import { EventEmitter } from "node:events";
import {
  RefreshWithChange,
  TransactionSession,
} from "../../../src/utils/TransactionUtils";

const session = (open: boolean) => ({ inTransaction: () => open });

describe("TransactionSession", () => {
  it("returns the session of an open transaction", async () => {
    const s = session(true);
    const req = {
      transactionID: "tx",
      payload: { db: { sessions: { tx: s } } },
    };
    await expect(TransactionSession(req)).resolves.toBe(s);
  });

  it("waits for a pending transaction ID", async () => {
    const s = session(true);
    const req = {
      transactionID: Promise.resolve(7),
      payload: { db: { sessions: { "7": s } } },
    };
    await expect(TransactionSession(req)).resolves.toBe(s);
  });

  it("returns undefined without an open transaction", async () => {
    const sessions = { tx: session(false) };
    await expect(TransactionSession(undefined)).resolves.toBeUndefined();
    await expect(TransactionSession({})).resolves.toBeUndefined();
    await expect(
      TransactionSession({
        transactionID: "tx",
        payload: { db: { sessions } },
      }),
    ).resolves.toBeUndefined();
    await expect(
      TransactionSession({
        transactionID: "gone",
        payload: { db: { sessions } },
      }),
    ).resolves.toBeUndefined();
    await expect(
      TransactionSession({
        transactionID: Promise.reject(new Error("no")),
        payload: { db: { sessions } },
      }),
    ).resolves.toBeUndefined();
  });
});

describe("RefreshWithChange", () => {
  const change = () => {
    const open = Object.assign(new EventEmitter(), {
      inTransaction: () => true,
    });
    const payload = { db: { sessions: { tx: open } } };
    return { payload, req: { payload, transactionID: "tx" }, session: open };
  };
  const registry = () => ({ Refresh: jest.fn().mockResolvedValue(undefined) });

  it("reloads inside the transaction, and once more when it has ended", async () => {
    const { payload, req, session: open } = change();
    const roles = registry();
    const rules = registry();
    await RefreshWithChange(roles, req, jest.fn());
    await RefreshWithChange(roles, req, jest.fn());
    await RefreshWithChange(rules, req, jest.fn());
    expect(roles.Refresh.mock.calls).toEqual([
      [payload, req],
      [payload, req],
    ]);
    open.emit("ended");
    expect(roles.Refresh).toHaveBeenCalledTimes(3);
    expect(roles.Refresh).toHaveBeenLastCalledWith(payload);
    expect(rules.Refresh).toHaveBeenCalledTimes(2);
  });

  it("reloads once without a transaction, and reports a failure", async () => {
    const roles = registry();
    const error = new Error("down");
    roles.Refresh.mockRejectedValue(error);
    const onError = jest.fn();
    await RefreshWithChange(roles, { payload: {} }, onError);
    expect(roles.Refresh.mock.calls).toEqual([[{}, undefined]]);
    expect(onError).toHaveBeenCalledWith(error);
  });
});
