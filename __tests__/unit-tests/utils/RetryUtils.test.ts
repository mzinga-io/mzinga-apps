import { RetryStartup } from "../../../src/utils/RetryUtils";

describe("utils", () => {
  describe("RetryStartup", () => {
    it("returns the first successful result", async () => {
      const step = jest
        .fn()
        .mockRejectedValueOnce(new Error("Unable to acquire IX lock"))
        .mockResolvedValueOnce("ok");
      await expect(RetryStartup("test", step, { delayMs: 0 })).resolves.toBe(
        "ok",
      );
      expect(step).toHaveBeenCalledTimes(2);
    });

    it("throws the last error after every attempt failed", async () => {
      const step = jest
        .fn()
        .mockRejectedValueOnce(new Error("first"))
        .mockRejectedValueOnce(new Error("second"))
        .mockRejectedValueOnce(new Error("third"));
      await expect(
        RetryStartup("test", step, { attempts: 3, delayMs: 0 }),
      ).rejects.toThrow("third");
      expect(step).toHaveBeenCalledTimes(3);
    });

    it("runs the step once when it succeeds", async () => {
      const step = jest.fn().mockResolvedValue(1);
      await RetryStartup("test", step);
      expect(step).toHaveBeenCalledTimes(1);
    });
  });
});
