import { ProcessUtils } from "../../../src/utils/ProcessUtils";

describe("utils", () => {
  describe("ProcessUtils", () => {
    afterEach(() => {
      ProcessUtils.Reset();
      jest.restoreAllMocks();
    });

    describe("LogUnhandledRejections", () => {
      it("logs an unhandled rejection instead of terminating the process", () => {
        const logger = { error: jest.fn() };
        ProcessUtils.LogUnhandledRejections(logger);

        // Jest intercepts real unhandled rejections, so emit the event directly.
        const error = new Error("boom");
        const rejected = Promise.reject(error);
        rejected.catch(() => undefined);
        process.emit("unhandledRejection", error, rejected);

        expect(logger.error).toHaveBeenCalledTimes(1);
        expect(logger.error).toHaveBeenCalledWith(
          { err: error },
          expect.stringContaining("Unhandled promise rejection"),
        );
      });

      it("registers the handler only once", () => {
        const before = process.listenerCount("unhandledRejection");
        const logger = { error: jest.fn() };
        ProcessUtils.LogUnhandledRejections(logger);
        ProcessUtils.LogUnhandledRejections(logger);
        expect(process.listenerCount("unhandledRejection")).toBe(before + 1);
      });

      it("removes the handler on Reset", () => {
        const before = process.listenerCount("unhandledRejection");
        ProcessUtils.LogUnhandledRejections({ error: jest.fn() });
        ProcessUtils.Reset();
        expect(process.listenerCount("unhandledRejection")).toBe(before);
      });
    });

    describe("ExitOnStartupFailure", () => {
      it("logs the error and exits with code 1", () => {
        const exit = jest
          .spyOn(process, "exit")
          .mockImplementation((() => undefined) as never);
        const logger = { error: jest.fn() };
        const error = new Error("cannot connect");

        ProcessUtils.ExitOnStartupFailure(logger)(error);

        expect(logger.error).toHaveBeenCalledWith(
          { err: error },
          "Server startup failed",
        );
        expect(exit).toHaveBeenCalledWith(1);
      });
    });
  });
});
