import { beforeEach, describe, expect, it, jest } from "@jest/globals";

describe("Shutdown", () => {
  let Shutdown: typeof import("../../../src/utils/Shutdown").Shutdown;
  const once = jest.spyOn(process, "once");

  beforeEach(() => {
    jest.resetModules();
    once.mockReset().mockReturnValue(process);
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    ({ Shutdown } = require("../../../src/utils/Shutdown"));
  });

  it("listens once, however many steps there are", () => {
    Shutdown.AddLast(() => undefined);
    Shutdown.Add(() => undefined);
    Shutdown.Add(() => undefined);
    expect(once.mock.calls.map(([name]) => name)).toEqual(["SIGTERM"]);
  });

  it("finishes the steps before the last ones, then exits", async () => {
    const done: string[] = [];
    Shutdown.AddLast(() => done.push("traces"));
    Shutdown.Add(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
      done.push("handover");
    });
    await Shutdown.Run((code) => done.push(`exit ${code}`));
    expect(done).toEqual(["handover", "traces", "exit 0"]);
  });

  it("exits when a step fails or hangs", async () => {
    const exit = jest.fn();
    Shutdown.Add(() => {
      throw new Error("no");
    });
    Shutdown.Add(() => new Promise(() => undefined));
    await Shutdown.Run(exit);
    expect(exit).toHaveBeenCalledWith(0);
  }, 5_000);
});
