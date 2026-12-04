type ErrorLogger = { error: (obj: object, msg: string) => void };

let unhandledRejectionHandler: ((reason: unknown) => void) | undefined;

export const ProcessUtils = {
  /**
   * Logs promise rejections that nothing handled, instead of letting Node
   * terminate the process (the default since Node 15). A bug in a single
   * request path, for example in a plugin's auth strategy, then costs that
   * request rather than taking the whole server down.
   *
   * Startup failures must still exit: handle the startup promise explicitly
   * (see `ExitOnStartupFailure`).
   */
  LogUnhandledRejections(logger: ErrorLogger): void {
    if (unhandledRejectionHandler) {
      return;
    }
    unhandledRejectionHandler = (reason: unknown) => {
      logger.error(
        { err: reason },
        "Unhandled promise rejection; the server keeps running",
      );
    };
    process.on("unhandledRejection", unhandledRejectionHandler);
  },

  /** Logs the error and exits with a failure code. */
  ExitOnStartupFailure(logger: ErrorLogger) {
    return (err: unknown): never => {
      logger.error({ err }, "Server startup failed");
      process.exit(1);
    };
  },

  /** For tests: removes the handler registered by `LogUnhandledRejections`. */
  Reset(): void {
    if (unhandledRejectionHandler) {
      process.off("unhandledRejection", unhandledRejectionHandler);
      unhandledRejectionHandler = undefined;
    }
  },
};
