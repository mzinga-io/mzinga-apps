import { DatabaseReady } from "../../../src/utils/DatabaseReady";

const database = (command: () => Promise<unknown>) => ({
  connection: { db: { command } },
});

describe("DatabaseReady", () => {
  it("is ready when the database answers", async () => {
    expect(await DatabaseReady(database(async () => ({ ok: 1 })))).toBe(true);
  });
  it("accepts the answer of any member, also without a primary", async () => {
    const command = jest.fn(async () => ({ ok: 1 }));
    await DatabaseReady(database(command));
    expect(command).toHaveBeenCalledWith(
      { ping: 1 },
      { readPreference: "nearest" },
    );
  });
  it("is not ready without a connection", async () => {
    expect(await DatabaseReady(undefined)).toBe(false);
    expect(await DatabaseReady({ connection: {} })).toBe(false);
  });
  it("is not ready when the ping fails", async () => {
    const failing = database(async () => {
      throw new Error("no primary");
    });
    expect(await DatabaseReady(failing)).toBe(false);
  });
  it("is not ready when the database doesn't answer in time", async () => {
    expect(
      await DatabaseReady(
        database(() => new Promise(() => {})),
        20,
      ),
    ).toBe(false);
  });
});
