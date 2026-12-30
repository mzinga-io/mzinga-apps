import type { NextFunction, Response } from "express";
import type { Payload } from "mzinga";
import { APIError, ValidationError } from "mzinga/errors";
import { AuditActions } from "../audit/AuthEvents";
import { RecordAudit } from "../audit/AuditLog";
import { Slugs } from "../collections/Slugs";
import { MZingaLogger } from "../utils/MZingaLogger";
import { ACCOUNT_EXPIRY_FIELD, IsExpired } from "./AccountExpiryModel";

/** Core just read these users from the database, with the date as it is now. */
const FRESH_STRATEGIES = ["local-jwt", "api-key"];

/** Core calls it when the password is right and before it makes a token. */
export const RefuseExpiredLogin = async ({ req, user }: any) => {
  if (!IsExpired(user)) {
    return user;
  }
  // Without the request: a refused login rolls its transaction back.
  await RecordAudit(
    req.payload,
    {
      action: AuditActions.LoginFailed,
      collection: Slugs.Users,
      documentId: String(user.id),
      outcome: "failure",
      administration: false,
      details: { method: "password", reason: "account-expired" },
    },
    { user: null },
  );
  throw new APIError(
    "This account has expired. Ask an administrator to extend it.",
    403,
    null,
    true,
  );
};

/** So that nobody locks the last administrator out by mistake. */
export const KeepOwnExpiry = ({ originalDoc, req, value }: any) => {
  const { user } = req;
  const time = (date: unknown) => (date ? new Date(date as any).getTime() : 0);
  if (
    originalDoc?.id !== undefined &&
    user?.collection === Slugs.Users &&
    String(user.id) === String(originalDoc.id) &&
    value !== undefined &&
    time(value) !== time(originalDoc[ACCOUNT_EXPIRY_FIELD])
  ) {
    throw new ValidationError([
      {
        field: ACCOUNT_EXPIRY_FIELD,
        message:
          "You can't change when your own account expires. Ask another administrator.",
      },
    ]);
  }
  return value;
};

const accountOf = (payload: Payload, id: string): Promise<any> =>
  (payload.db as any).findOne({
    collection: Slugs.Users,
    where: { id: { equals: id } },
    req: { payload },
  });

/**
 * Express middleware, registered after the authentication. However a person was
 * recognised (login, API key, external provider), after the expiry date the
 * request continues as anonymous. Nothing of the account changes, so a later
 * date brings back password, key and open sessions.
 */
export const RequireLiveAccount = async (
  req: any,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  const user = req?.user;
  if (user?.collection !== Slugs.Users) {
    next();
    return;
  }
  try {
    const account = FRESH_STRATEGIES.includes(user._strategy)
      ? user
      : await accountOf(req.payload, String(user.id));
    if (!account || IsExpired(account)) {
      req.user = null;
    }
  } catch (error) {
    MZingaLogger.Instance?.error(
      `[ACCOUNTS] Could not check whether an account expired: ${(error as Error)?.message}`,
    );
    res
      .status(503)
      .json({ errors: [{ message: "Mzinga can't check your login now." }] });
    return;
  }
  next();
};
