import { StartPasswords } from "../../../src/passwords/StartPasswords";
import { MZingaLogger } from "../../../src/utils/MZingaLogger";

describe("the collection of passwords", () => {
  const start = async (createCollection: jest.Mock) => {
    const warn = jest.fn();
    const logger = jest
      .spyOn(MZingaLogger, "Instance", "get")
      .mockReturnValue({ warn } as any);
    await StartPasswords({
      db: { connection: { db: { createCollection } } },
    } as any);
    logger.mockRestore();
    return warn;
  };

  it("is made at the start", async () => {
    const create = jest.fn().mockResolvedValue({});
    expect(await start(create)).not.toHaveBeenCalled();
    expect(create).toHaveBeenCalledWith("mzinga_passwords");
  });

  it("can be there already, and never stops the start", async () => {
    const there = jest.fn().mockRejectedValue({ code: 48 });
    expect(await start(there)).not.toHaveBeenCalled();
    const broken = jest.fn().mockRejectedValue(new Error("no rights"));
    expect(await start(broken)).toHaveBeenCalledWith(
      expect.stringContaining("no rights"),
    );
  });
});
