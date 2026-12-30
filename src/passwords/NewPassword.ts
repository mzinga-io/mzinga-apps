import { APIError } from "mzinga/errors";
import { AUDIT_OWN_PASSWORD_CONTEXT } from "../audit/AuditLog";
import { Slugs } from "../collections/Slugs";
import { IsPasswordCheck } from "../secondStep/SecondStep";
import {
  IsPasswordExpired,
  IsUsedBeforeBy,
  USED_BEFORE,
} from "./PasswordHistory";
import {
  MUST_CHANGE_PASSWORD_FIELD,
  type NewPasswordQuestion,
  PasswordProblem,
} from "./PasswordModel";
import { RulesFrom } from "./PasswordRules";

/**
 * A password that an administrator chose is only for one login, and one that is
 * too old for none: the person sends a new one with it. Two hooks before the
 * token is made, with the second step between them: its code works only once,
 * so the new password has to be right before the code is asked for, and is
 * saved only after it.
 */
type Reason = NewPasswordQuestion["reason"];

const FIRST: Record<Reason, string> = {
  temporary: "Choose a new password. The one you have is only for one login.",
  expired: "Choose a new password. The one you have is too old.",
};

const ask = (reason: Reason, message = FIRST[reason]) =>
  new APIError(
    message,
    401,
    {
      newPassword: { rules: RulesFrom(), reason } satisfies NewPasswordQuestion,
    },
    true,
  );

const reasonOf = async (args: any): Promise<Reason | null> => {
  if (IsPasswordCheck(args)) {
    return null;
  }
  if (args.user?.[MUST_CHANGE_PASSWORD_FIELD] === true) {
    return "temporary";
  }
  return (await IsPasswordExpired(args.req, String(args.user.id)))
    ? "expired"
    : null;
};

/** The requests whose new password was found right, by their body. */
const checked = new WeakSet<object>();

export const AskNewPassword = async (args: any) => {
  const { req, user } = args;
  const reason = await reasonOf(args);
  if (!reason) {
    return user;
  }
  const { password, newPassword } = (req.body || {}) as Record<string, unknown>;
  // In GraphQL the password isn't in the body: the login page takes it.
  if (newPassword === undefined || typeof password !== "string") {
    throw ask(reason);
  }
  const problem =
    newPassword === password
      ? "Choose another password than the one you have."
      : PasswordProblem(newPassword, RulesFrom());
  if (problem) {
    throw ask(reason, problem);
  }
  if (await IsUsedBeforeBy(req, String(user.id), String(newPassword))) {
    throw ask(reason, USED_BEFORE);
  }
  checked.add(req.body);
  return user;
};

export const SaveNewPassword = async (args: any) => {
  const { req, user } = args;
  if (!req.body || !checked.has(req.body)) {
    return user;
  }
  checked.delete(req.body);
  const values = { [MUST_CHANGE_PASSWORD_FIELD]: false };
  await req.payload.update({
    collection: Slugs.Users,
    id: user.id,
    data: { ...values, password: req.body.newPassword },
    depth: 0,
    overrideAccess: true,
    // In the transaction of the login, but with a context of its own.
    req: Object.create(req),
    context: { [AUDIT_OWN_PASSWORD_CONTEXT]: true },
  });
  return { ...user, ...values };
};

/** The own password, set by the person: nothing is left to change. */
export const ForgetMustChange = ({ data, originalDoc, req, value }: any) =>
  typeof data?.password === "string" &&
  data.password &&
  originalDoc?.id !== undefined &&
  req?.user?.collection === Slugs.Users &&
  String(req.user.id) === String(originalDoc.id)
    ? false
    : value;

/** The same after a reset with the link of the email, which has no hooks. */
export const ForgetMustChangeAfterReset = async ({ event, req, user }: any) => {
  if (event === "passwordReset" && user) {
    await req.payload.db.updateOne({
      collection: Slugs.Users,
      id: user.id,
      data: { [MUST_CHANGE_PASSWORD_FIELD]: false },
      req,
    });
  }
};
