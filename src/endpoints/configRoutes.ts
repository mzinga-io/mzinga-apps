import type { Express, RequestHandler } from "express";
import { EnvUtils } from "../utils/EnvUtils";
import { MZingaLogger } from "../utils/MZingaLogger";

// server.ts loads this module before Payload starts: keep it free of
// collection and config imports.

/** Removed in 2.0: only read to warn that it no longer does anything. */
export const CUSTOM_COLLECTIONS_ACCESS_ENV = "CUSTOM_COLLECTIONS_CONFIG_ACCESS";
export const DEBUG_HOOKS_ENV = "DEBUG_HOOKS_ENABLED";

type Env = Record<string, string | undefined>;

/** `/debug/hooks/*` logs posted bodies; off unless DEBUG_HOOKS_ENABLED=true. */
export const IsDebugHooksEnabled = (env: Env = process.env): boolean =>
  EnvUtils.GetAsBoolean(env[DEBUG_HOOKS_ENV]);

export const DebugHooksHandler: RequestHandler = (req, res) => {
  const { collection, field, hook } = req.params;
  MZingaLogger.Instance?.debug(
    `[WEBHOOKS] ${collection}${field ? `.${field}` : ""}.${hook}: ${JSON.stringify(
      req.body,
    )}`,
  );
  res.send("OK");
};

export const RegisterConfigRoutes = (
  app: Express,
  env: Env = process.env,
): void => {
  if (IsDebugHooksEnabled(env)) {
    app.use("/debug/hooks/:collection/:field/:hook", DebugHooksHandler);
    app.use("/debug/hooks/:collection/:hook", DebugHooksHandler);
    MZingaLogger.Instance?.info(
      `[CONFIG] /debug/hooks is enabled (${DEBUG_HOOKS_ENV})`,
    );
  }
  if (env[CUSTOM_COLLECTIONS_ACCESS_ENV]) {
    MZingaLogger.Instance?.warn(
      `[CONFIG] ${CUSTOM_COLLECTIONS_ACCESS_ENV} is no longer used: GET /configs/custom-collections was removed in Mzinga 2.0. The admin UI reads GET /api/admin/custom-collections, for logged-in users only.`,
    );
  }
};
