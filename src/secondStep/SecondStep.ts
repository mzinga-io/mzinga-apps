import type { Response } from "express";
import type { Payload } from "mzinga";
import type { Endpoint } from "mzinga/config";
import { APIError } from "mzinga/errors";
import type { PayloadRequest } from "mzinga/types";
import { AuditActions } from "../audit/AuthEvents";
import { RecordAudit } from "../audit/AuditLog";
import { Slugs } from "../collections/Slugs";
import {
  IsUsedBefore,
  KeepPassword,
  USED_BEFORE,
} from "../passwords/PasswordHistory";
import { PasswordProblem } from "../passwords/PasswordModel";
import { PasswordError, RulesFrom } from "../passwords/PasswordRules";
import { STEP_CONTEXT, type SessionStep } from "../sessions/SessionModel";
import {
  NotePrivileged,
  RequireConfirmation,
} from "../privileged/PrivilegedAccess";
import { ADMIN_ROLE, IsPrivilegedOn } from "../privileged/PrivilegedSettings";
import { IsExternalLogin } from "../utils/ExternalLogin";
import { ROLES_SLUG } from "../utils/RolesRegistry";
import { LOCKED, MailCode, SecondStepDeps } from "./SecondStepCodes";
import {
  SECOND_STEP_HEADER,
  SECOND_STEP_PATH,
  SECOND_STEP_ROLE_FIELD,
  type SecondStepMethod,
  type SecondStepQuestion,
  type SecondStepState,
} from "./SecondStepModel";
import { MethodsOf, type SecondStepRecord } from "./SecondStepStore";
import { TotpAddress } from "./Totp";

/** Set by the check of a password: the login stops before it gives a token. */
const CHECK_CONTEXT = "mzingaPasswordCheck";
class PasswordIsRight extends Error {}

/** Somebody who is logged in types the password again: it isn't a login. */
export const IsPasswordCheck = ({ context, req }: any): boolean =>
  Boolean(context?.[CHECK_CONTEXT] || req?.context?.[CHECK_CONTEXT]);

const available = (): SecondStepMethod[] => [
  "app",
  ...(SecondStepDeps.canMail() ? (["email"] as const) : []),
];

export { SecondStepDeps };

/** Whether one of the roles needs it. Built-in roles can have the setting too. */
export const IsRequired = async (
  payload: Payload,
  roles: unknown,
): Promise<boolean> => {
  const ids = (Array.isArray(roles) ? roles : []).map((role) =>
    String(role?.id ?? role),
  );
  if (ids.includes(ADMIN_ROLE) && IsPrivilegedOn()) {
    return true;
  }
  if (!ids.length || !(payload.collections as any)?.[ROLES_SLUG]) {
    return false;
  }
  const { docs } = await payload.find({
    collection: ROLES_SLUG as any,
    where: {
      and: [
        { id: { in: ids } },
        { [SECOND_STEP_ROLE_FIELD]: { equals: true } },
      ],
    },
    depth: 0,
    limit: 1,
    pagination: false,
    overrideAccess: true,
  } as any);
  return docs.length > 0;
};

const audit = (
  payload: Payload,
  action: string,
  userId: string,
  user: any,
  details: Record<string, unknown> = {},
  outcome: "success" | "failure" = "success",
) =>
  // Without the request: a refused login rolls its transaction back.
  RecordAudit(
    payload,
    {
      action,
      collection: Slugs.Users,
      documentId: userId,
      outcome,
      administration: outcome === "success",
      details,
    },
    { user },
  );

const ask = (message: string, secondStep: SecondStepQuestion) =>
  new APIError(message, 401, { secondStep }, true);

const text = (value: unknown): string =>
  typeof value === "string" ? value.trim().slice(0, 300) : "";

/** For the list of sessions: how the person got in. */
const rememberStep = (req: any, step: SessionStep) => {
  req.context = { ...req.context, [STEP_CONTEXT]: step };
};

/** Core calls it when the password is right and before it makes a token. */
export const AskSecondStep = async ({ req, user, context }: any) => {
  if (IsPasswordCheck({ context, req })) {
    throw new PasswordIsRight();
  }
  const payload: Payload = req.payload;
  const store = SecondStepDeps.store(payload);
  const id = String(user.id);
  const record = await store.Get(id);
  const methods = MethodsOf(record);
  const body = (req.body || {}) as Record<string, unknown>;
  if (!methods.length) {
    // The first user of a new installation is made and logged in at once.
    // Nothing that needs an administrator works before the setup.
    const isFirst = String(req.path || "").endsWith("/first-register");
    if (isFirst || !(await IsRequired(payload, user.roles))) {
      return user;
    }
    throw ask("Your account needs a second step at login. Set it up now.", {
      needs: "setup",
      methods: available(),
      setupTicket: await store.NewTicket(id, "setup"),
    });
  }
  const ticket = text(body.secondStepTicket);
  if (ticket && (await store.TicketOf("done", ticket, true)) === id) {
    rememberStep(req, "setup");
    return user;
  }
  const code =
    text(body.secondStepCode) || text(req.headers?.[SECOND_STEP_HEADER]);
  if (store.IsLocked(record)) {
    throw new APIError(LOCKED, 429, null, true);
  }
  if (!code) {
    const sent =
      methods.includes("email") &&
      (methods.length === 1 || body.secondStepMail === true);
    if (sent) {
      await MailCode(payload, store, user, "login");
    }
    throw ask("Enter your code.", {
      needs: "code",
      methods,
      ...(sent ? { sent } : {}),
    });
  }
  const result = await store.Check(id, code);
  if (result === "wrong" || result === "locked") {
    await audit(
      payload,
      AuditActions.LoginFailed,
      id,
      null,
      { method: "password", reason: "wrong-code" },
      "failure",
    );
    if (result === "locked") {
      throw new APIError(LOCKED, 429, null, true);
    }
    throw ask("This code isn't right, or it was used already.", {
      needs: "code",
      methods,
    });
  }
  if (result === "recovery") {
    await audit(payload, AuditActions.RecoveryCodeUsed, id, {
      ...user,
      collection: Slugs.Users,
    });
  }
  rememberStep(req, result);
  return user;
};

/** The person has a second step, or must have one. */
const isProtected = async (payload: Payload, user: any): Promise<boolean> =>
  MethodsOf(await SecondStepDeps.store(payload).Get(String(user.id))).length >
    0 || IsRequired(payload, user.roles);

/** The account that a reset link belongs to. */
const accountOfToken = async (
  payload: Payload,
  token: unknown,
): Promise<any> => {
  if (typeof token !== "string" || !token) {
    return null;
  }
  return (payload.db as any).findOne({
    collection: Slugs.Users,
    where: {
      resetPasswordToken: { equals: token },
      resetPasswordExpiration: { greater_than: new Date() },
    },
    req: { payload },
  });
};

/**
 * What is wrong with the new password. Core changes the account without the
 * hooks of a change, so the old one is kept here for the next time.
 */
const problemOfReset = async (
  payload: Payload,
  account: any,
  password: any,
): Promise<string | null> => {
  const problem = PasswordProblem(password, RulesFrom());
  if (problem || !account) {
    return problem;
  }
  if (await IsUsedBefore({ payload }, account, password)) {
    return USED_BEFORE;
  }
  await KeepPassword({ payload }, account);
  return null;
};

const resetWithoutLogin = async (
  payload: Payload,
  { token, password }: any,
) => {
  const { user } = (await payload.resetPassword({
    collection: Slugs.Users as any,
    data: { token, password },
    overrideAccess: true,
  } as any)) as any;
  return { id: user.id, email: user.email };
};

/**
 * Core logs in whoever resets the password. With a second step the mailbox
 * alone must not be enough: the person logs in afterwards.
 */
const resetPassword = async (req: any, res: Response, next: any) => {
  // Anything else could be read differently here and in core.
  if (typeof req.body?.token !== "string") {
    fail(res, 400, "The token is missing.");
    return;
  }
  const account = await accountOfToken(req.payload, req.body.token);
  const problem = await problemOfReset(req.payload, account, req.body.password);
  if (problem) {
    next(PasswordError(problem));
    return;
  }
  if (!account || !(await isProtected(req.payload, account))) {
    next();
    return;
  }
  const user = await resetWithoutLogin(req.payload, req.body);
  res.status(200).json({ message: "Password reset successfully.", user });
};

/** The same for GraphQL: put in the place of core's mutation. */
export const SecondStepMutations = (_graphQL: unknown, payload: any) => {
  const name = "resetPasswordUser";
  const core = payload.Mutation?.fields?.[name];
  return core
    ? {
        [name]: {
          ...core,
          resolve: async (
            source: unknown,
            args: any,
            context: any,
            info: any,
          ) => {
            const account = await accountOfToken(payload, args?.token);
            const problem = await problemOfReset(
              payload,
              account,
              args?.password,
            );
            if (problem) {
              throw new APIError(problem, 400, null, true);
            }
            return account && (await isProtected(payload, account))
              ? { token: null, user: await resetWithoutLogin(payload, args) }
              : core.resolve(source, args, context, info);
          },
        },
      }
    : {};
};

const fail = (res: Response, status: number, message: string) => {
  res.status(status).json({ errors: [{ message }] });
};

const personOf = (req: PayloadRequest): any => {
  const user = req.user as any;
  return user?.collection === Slugs.Users && user._strategy !== "api-key"
    ? user
    : null;
};

const rawAccount = (payload: Payload, id: string): Promise<any> =>
  (payload.db as any).findOne({
    collection: Slugs.Users,
    where: { id: { equals: id } },
    req: { payload },
  });

/**
 * Whether this person can type a password of Mzinga. After a login with an
 * external provider only who has a second step here surely can.
 */
const hasOwnPassword = async (
  payload: Payload,
  person: any,
  account: any,
): Promise<boolean> =>
  Boolean(account?.hash) &&
  (!IsExternalLogin(person) ||
    MethodsOf(await SecondStepDeps.store(payload).Get(String(person.id)))
      .length > 0);

/** Through core's login, so wrong passwords count and lock as always. */
const isPassword = async (
  payload: Payload,
  email: string,
  password: string,
): Promise<boolean> => {
  try {
    await payload.login({
      collection: Slugs.Users as any,
      data: { email, password } as any,
      context: { [CHECK_CONTEXT]: true },
    } as any);
  } catch (error) {
    if (error instanceof PasswordIsRight) {
      return true;
    }
    if ((error as any)?.status >= 500 || !(error as any)?.status) {
      throw error;
    }
  }
  return false;
};

/**
 * Who may change the second step: a person with the ticket of the login, or a
 * logged-in person who types the password again, and a code when there is a
 * second step already.
 */
const allowed = async (
  req: PayloadRequest,
  res: Response,
): Promise<{ account: any; record: SecondStepRecord | null } | null> => {
  const payload = req.payload as any as Payload;
  const store = SecondStepDeps.store(payload);
  const body = (req.body || {}) as Record<string, unknown>;
  const ticket = text(body.setupTicket);
  if (ticket) {
    const id = await store.TicketOf("setup", ticket, false);
    const account = id && (await rawAccount(payload, id));
    const record = id ? await store.Get(id) : null;
    if (!account || MethodsOf(record).length) {
      fail(res, 401, "This took too long. Log in again.");
      return null;
    }
    return { account, record };
  }
  const person = personOf(req);
  if (!person) {
    fail(res, 401, "Log in first.");
    return null;
  }
  const account = await rawAccount(payload, String(person.id));
  if (!(await hasOwnPassword(payload, person, account))) {
    fail(res, 409, "You log in with an external provider: set it up there.");
    return null;
  }
  if (
    !(await isPassword(payload, account.email, String(body.password || "")))
  ) {
    fail(res, 403, "The password isn't right.");
    return null;
  }
  const record = await store.Get(String(account.id));
  const methods = MethodsOf(record);
  if (methods.length) {
    const code = text(body.currentCode);
    if (!code) {
      const isMailed = methods.includes("email");
      if (isMailed) {
        await MailCode(payload, store, account, "login");
      }
      fail(
        res,
        403,
        isMailed
          ? "We sent a code to your email. Enter it, too."
          : "Enter a code from your app, too.",
      );
      return null;
    }
    const result = await store.Check(String(account.id), code);
    if (result === "locked" || result === "wrong") {
      fail(
        res,
        result === "locked" ? 429 : 403,
        result === "locked"
          ? LOCKED
          : "The code isn't right, or it was used already. Wait for the next one.",
      );
      return null;
    }
  }
  return { account, record };
};

const state = async (req: PayloadRequest, res: Response) => {
  const person = personOf(req);
  if (!person) {
    fail(res, 401, "Log in first.");
    return;
  }
  const payload = req.payload as any as Payload;
  const id = String(person.id);
  const record = await SecondStepDeps.store(payload).Get(id);
  res.json({
    ownPassword: await hasOwnPassword(
      payload,
      person,
      await rawAccount(payload, id),
    ),
    methods: MethodsOf(record),
    available: available(),
    required: await IsRequired(payload, person.roles),
    recoveryCodesLeft: record?.recovery?.length || 0,
  } satisfies SecondStepState);
};

const start = async (req: PayloadRequest, res: Response) => {
  const method = (req.body as any)?.method as SecondStepMethod;
  if (!available().includes(method)) {
    fail(res, 400, "Choose the app or email.");
    return;
  }
  const who = await allowed(req, res);
  if (!who) {
    return;
  }
  const payload = req.payload as any as Payload;
  const store = SecondStepDeps.store(payload);
  const id = String(who.account.id);
  // The next request proves with it that the password was typed.
  const setupTicket = await store.NewTicket(id, "setup");
  if (method === "email") {
    await MailCode(payload, store, who.account, "setup");
    res.json({ setupTicket, email: who.account.email });
    return;
  }
  const secret = await store.StartApp(id);
  res.json({
    setupTicket,
    secret,
    address: TotpAddress(
      secret,
      `Mzinga ${new URL(req.payload.config.serverURL).hostname}`,
      who.account.email,
    ),
  });
};

const confirm = async (req: PayloadRequest, res: Response) => {
  const body = (req.body || {}) as Record<string, unknown>;
  const payload = req.payload as any as Payload;
  const store = SecondStepDeps.store(payload);
  const id = await store.TicketOf("setup", text(body.setupTicket), false);
  if (!id || !["app", "email"].includes(String(body.method))) {
    fail(res, 401, "This took too long. Start again.");
    return;
  }
  const method = body.method as SecondStepMethod;
  const result = await store.Confirm(id, method, text(body.code));
  if (result === "locked") {
    fail(res, 429, LOCKED);
    return;
  }
  if (result === "wrong") {
    fail(res, 400, "This code isn't right. Try the next one.");
    return;
  }
  await store.TicketOf("setup", text(body.setupTicket), true);
  const account = await rawAccount(payload, id);
  await audit(
    payload,
    AuditActions.SecondStepOn,
    id,
    { id, email: account?.email, collection: Slugs.Users },
    { method },
  );
  res.json({
    recoveryCodes: result.recoveryCodes,
    // For whoever sets it up while logging in: the password is still needed.
    ...(personOf(req)
      ? {}
      : { secondStepTicket: await store.NewTicket(id, "done") }),
  });
};

const newRecoveryCodes = async (req: PayloadRequest, res: Response) => {
  const who = await allowed(req, res);
  if (!who) {
    return;
  }
  if (!MethodsOf(who.record).length) {
    fail(res, 409, "Set up the second step first.");
    return;
  }
  const store = SecondStepDeps.store(req.payload as any);
  res.json({
    recoveryCodes: await store.NewRecoveryCodes(String(who.account.id)),
  });
};

const turnOff = async (req: PayloadRequest, res: Response) => {
  const payload = req.payload as any as Payload;
  const person = personOf(req);
  if (person && (await IsRequired(payload, person.roles))) {
    fail(res, 409, "One of your roles needs it. You can only change the app.");
    return;
  }
  // The ticket is for the setup only.
  delete (req.body as any)?.setupTicket;
  const who = await allowed(req, res);
  if (!who) {
    return;
  }
  const id = String(who.account.id);
  await SecondStepDeps.store(payload).TurnOff(id);
  await audit(payload, AuditActions.SecondStepOff, id, person);
  res.json({ message: "The second step is off." });
};

/** For somebody who lost the phone and the recovery codes. */
const reset = async (req: PayloadRequest, res: Response) => {
  const admin = personOf(req);
  if (!admin?.roles?.includes("admin")) {
    fail(res, req.user ? 403 : 401, "Only an administrator can do this.");
    return;
  }
  const id = String(req.params.id);
  if (id === String(admin.id)) {
    fail(res, 409, "For your own account use the page of the second step.");
    return;
  }
  const payload = req.payload as any as Payload;
  await RequireConfirmation(admin);
  await SecondStepDeps.store(payload).TurnOff(id);
  await audit(payload, AuditActions.SecondStepReset, id, admin);
  NotePrivileged(`Turned off the second step of user ${id}`);
  res.json({ message: "The second step of this person is off." });
};

/** Which methods a person has: for administrators, on the form of the user. */
const stateOfUser = async (req: PayloadRequest, res: Response) => {
  const admin = personOf(req);
  if (!admin?.roles?.includes("admin")) {
    fail(res, req.user ? 403 : 401, "Only an administrator can see this.");
    return;
  }
  res.json({
    methods: MethodsOf(
      await SecondStepDeps.store(req.payload as any).Get(String(req.params.id)),
    ),
  });
};

const handle =
  (handler: (req: any, res: any, next: any) => Promise<unknown>) =>
  async (req: any, res: any, next: any) => {
    res.set("Cache-Control", "no-store");
    try {
      await handler(req, res, next);
    } catch (error) {
      next(error);
    }
  };

/** Under `/api/users`, before core's own addresses. */
export const SecondStepEndpoints: Endpoint[] = (
  [
    ["/reset-password", "post", resetPassword],
    [SECOND_STEP_PATH, "get", state],
    [`${SECOND_STEP_PATH}/start`, "post", start],
    [`${SECOND_STEP_PATH}/confirm`, "post", confirm],
    [`${SECOND_STEP_PATH}/recovery-codes`, "post", newRecoveryCodes],
    [`${SECOND_STEP_PATH}/off`, "post", turnOff],
    [`/:id${SECOND_STEP_PATH}`, "get", stateOfUser],
    [`/:id${SECOND_STEP_PATH}/reset`, "post", reset],
  ] as const
).map(([path, method, handler]) => ({
  path,
  method,
  handler: handle(handler),
}));

/** Nothing is left of a deleted person. */
export const ForgetSecondStep = async ({ id, req }: any) => {
  await SecondStepDeps.store(req.payload).TurnOff(String(id));
};
