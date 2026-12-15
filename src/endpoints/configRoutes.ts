import type {
  Express,
  NextFunction,
  Request,
  RequestHandler,
  Response,
} from "express";
import { EnvUtils } from "../utils/EnvUtils";
import { MZingaLogger } from "../utils/MZingaLogger";

// server.ts loads this module before Payload starts: keep it free of
// collection and config imports.

export const CUSTOM_COLLECTIONS_ACCESS_ENV = "CUSTOM_COLLECTIONS_CONFIG_ACCESS";
export const DEBUG_HOOKS_ENV = "DEBUG_HOOKS_ENABLED";

export type CustomCollectionsAccess = "public" | "internal";

type Env = Record<string, string | undefined>;

/**
 * Who may read `GET /configs/custom-collections`:
 * - `public` (default, as before): anyone. The backoffice admin UI fetches it
 *   from the browser to show custom entities.
 * - `internal`: only the pod itself (loopback, no proxy headers), which is how
 *   Mzinga loads its own config. The admin UI served by that pod then shows no
 *   custom entities, so use it where browsers don't load the admin UI, such as
 *   the API Deployment.
 */
export const GetCustomCollectionsAccess = (
  env: Env = process.env,
): CustomCollectionsAccess => {
  const value = (env[CUSTOM_COLLECTIONS_ACCESS_ENV] || "").trim().toLowerCase();
  if (!value || value === "public") return "public";
  if (value === "internal") return "internal";
  MZingaLogger.Instance?.warn(
    `[CONFIG] ${CUSTOM_COLLECTIONS_ACCESS_ENV}="${value}" is not "public" or "internal": using "public"`,
  );
  return "public";
};

/** `/debug/hooks/*` logs posted bodies; off unless DEBUG_HOOKS_ENABLED=true. */
export const IsDebugHooksEnabled = (env: Env = process.env): boolean =>
  EnvUtils.GetAsBoolean(env[DEBUG_HOOKS_ENV]);

const LOOPBACK = /^(127\.\d+\.\d+\.\d+|::1|::ffff:127\.\d+\.\d+\.\d+)$/;
const PROXY_HEADERS = [
  "x-forwarded-for",
  "x-real-ip",
  "forwarded",
  "x-envoy-external-address",
];

/**
 * A request made from inside the pod: loopback peer and no proxy headers. A
 * sidecar or proxy on the same pod also connects from loopback, but adds
 * forwarding headers, so its requests don't count as internal.
 */
export const IsInternalRequest = (req: Request): boolean => {
  const peer = req.socket?.remoteAddress || "";
  if (!LOOPBACK.test(peer)) return false;
  return !PROXY_HEADERS.some((header) => req.headers?.[header] !== undefined);
};

export const CustomCollectionsHandler =
  (
    access: CustomCollectionsAccess,
    load: () => Promise<unknown>,
  ): RequestHandler =>
  async (req: Request, res: Response, next: NextFunction) => {
    if (access === "internal" && !IsInternalRequest(req)) {
      // Answer like any unknown route.
      next();
      return;
    }
    try {
      res.json(await load());
    } catch (error) {
      next(error);
    }
  };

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
  loadCustomCollections: () => Promise<unknown>,
  env: Env = process.env,
): void => {
  if (IsDebugHooksEnabled(env)) {
    app.use("/debug/hooks/:collection/:field/:hook", DebugHooksHandler);
    app.use("/debug/hooks/:collection/:hook", DebugHooksHandler);
    MZingaLogger.Instance?.info(
      `[CONFIG] /debug/hooks is enabled (${DEBUG_HOOKS_ENV})`,
    );
  }
  const access = GetCustomCollectionsAccess(env);
  if (access === "internal") {
    MZingaLogger.Instance?.info(
      `[CONFIG] /configs/custom-collections answers in-pod requests only (${CUSTOM_COLLECTIONS_ACCESS_ENV}=internal)`,
    );
  }
  app.get(
    "/configs/custom-collections",
    CustomCollectionsHandler(access, loadCustomCollections),
  );
};
