import { TransactionSession } from "../../../src/utils/TransactionUtils";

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
