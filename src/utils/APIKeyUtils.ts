import { MZingaLogger } from "./MZingaLogger";

type Next = () => void;

const warned = new Set<string>();

export const APIKeyUtils = {
  /**
   * Express middleware, registered after Payload's authentication. Core's API
   * key strategy finds the user by the key's hash alone; this also requires
   * the user's `enableAPIKey` to be true. Otherwise the request continues as
   * anonymous, the same as with an unknown key.
   */
  RequireEnabledAPIKey(req: any, _res: unknown, next: Next): void {
    const user = req?.user;
    if (user?._strategy === "api-key" && user.enableAPIKey !== true) {
      MZingaLogger.Instance?.warn(
        `Ignoring API key of user ${user.id}: the key isn't enabled`,
      );
      req.user = null;
    } else if (user?._strategy === "api-key" && !warned.has(String(user.id))) {
      warned.add(String(user.id));
      MZingaLogger.Instance?.warn(
        `API key of user ${user.id} used: user API keys are deprecated, use an API client (Admin > API clients). See scripts/migrateUserApiKeys.`,
      );
    }
    next();
  },
};
