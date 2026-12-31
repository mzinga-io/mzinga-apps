import { ForOthers } from "../removedFields/RemovedFields";
import { AsyncLocalStorage } from "async_hooks";
import type { NextFunction, Response } from "express";
import type { Payload } from "mzinga";
import { APIError } from "mzinga/errors";
import { IsExpired } from "../accounts/AccountExpiryModel";
import { AuditedCollections, SettingsOf } from "../audit/AuditHooks";
import { ActorOf, Diff, RecordAudit } from "../audit/AuditLog";
import { AuditActions } from "../audit/AuthEvents";
import { Slugs } from "../collections/Slugs";
import {
  LOCKED,
  MailCode,
  SecondStepDeps,
} from "../secondStep/SecondStepCodes";
import {
  SECOND_STEP_HEADER,
  type SecondStepMethod,
} from "../secondStep/SecondStepModel";
import { type CodeResult, MethodsOf } from "../secondStep/SecondStepStore";
import { DeviceOf } from "../sessions/SessionModel";
import { EXTERNAL_LOGINS, IsExternalLogin } from "../utils/ExternalLogin";
import { MZingaLogger } from "../utils/MZingaLogger";
import { AfterCommit } from "../utils/TransactionUtils";
import type { PrivilegedQuestion } from "./PrivilegedModel";
import { ADMIN_ROLE, IsAdmin, IsPrivilegedOn } from "./PrivilegedSettings";

type Current = {
  req: any;
  /** One code for one request, however many records it changes. */
  confirmation?: Promise<void>;
  code?: CodeResult;
  /** The request sets a password: core hides it from the later hooks. */
  hasPassword?: boolean;
  /** What was done, in words, for the message. */
  done: string[];
};
/** Mzinga's own code doesn't always pass the request on to a change. */
const current = new AsyncLocalStorage<Current>();

/** The login of a person in a browser or an application, not a key. */
const LOGINS = ["local-jwt", ...EXTERNAL_LOGINS];
const isPerson = (user: any): boolean =>
  user?.collection === Slugs.Users && LOGINS.includes(user._strategy);

/** Administration (AO1), except the own assistants: they come with a login. */
export const PrivilegedCollections = (): string[] =>
  Object.keys(AuditedCollections()).filter(
    (slug) => slug !== Slugs.McpAssistants,
  );

const ask = (message: string, privileged: PrivilegedQuestion, status = 403) =>
  new APIError(message, status, { privileged } as any, true);

const rawAccount = (payload: Payload, id: string): Promise<any> =>
  (payload.db as any).findOne({
    collection: Slugs.Users,
    where: { id: { equals: id } },
    req: { payload },
  });

/** Who logs in with an external provider has no second step here: by email. */
const waysOf = async (
  payload: Payload,
  user: any,
): Promise<SecondStepMethod[]> => {
  const id = String(user.id);
  const methods = MethodsOf(await SecondStepDeps.store(payload).Get(id));
  if (methods.length || !SecondStepDeps.canMail()) {
    return methods;
  }
  return IsExternalLogin(user) || !(await rawAccount(payload, id))?.hash
    ? ["email"]
    : [];
};

const confirm = async (request: Current, user: any): Promise<void> => {
  const { payload, headers } = request.req;
  if (!isPerson(user)) {
    throw ask(
      "This needs an administrator who logs in and confirms it with a code. API keys and assistants can't: do it in the backoffice.",
      { needs: "person", methods: [] },
    );
  }
  const store = SecondStepDeps.store(payload);
  const id = String(user.id);
  const methods = await waysOf(payload, user);
  if (!methods.length && IsExternalLogin(user)) {
    throw ask(
      "Mzinga sends you the code for this by email, but it has no mail service. Tell whoever runs it.",
      { needs: "person", methods },
    );
  }
  if (!methods.length) {
    throw ask(
      "Administrators need a second step at login. Set it up first: Second step, in your account.",
      { needs: "setup", methods },
    );
  }
  if (store.IsLocked(await store.Get(id))) {
    throw new APIError(LOCKED, 429, null, true);
  }
  const code = String(headers?.[SECOND_STEP_HEADER] || "")
    .trim()
    .slice(0, 300);
  if (!code) {
    const sent = !methods.includes("app");
    if (sent) {
      await MailCode(payload, store, user, "confirm");
    }
    throw ask("Confirm this change with a code.", {
      needs: "code",
      methods,
      ...(sent ? { sent } : {}),
    });
  }
  const result = await store.Check(id, code, "confirm");
  if (result === "wrong" || result === "locked") {
    // Without the request: the refused change is rolled back.
    await RecordAudit(
      payload,
      {
        action: AuditActions.ConfirmationFailed,
        collection: Slugs.Users,
        documentId: id,
        outcome: "failure",
      },
      { user },
    );
    if (result === "locked") {
      throw new APIError(LOCKED, 429, null, true);
    }
    throw ask(
      "This code isn't right, or it was used already. Wait for the next one.",
      { needs: "code", methods },
    );
  }
  if (result === "recovery") {
    await RecordAudit(
      payload,
      {
        action: AuditActions.RecoveryCodeUsed,
        collection: Slugs.Users,
        documentId: id,
      },
      { user },
    );
  }
  request.code = result;
};

/**
 * Before each administration action. Throws unless the request has a code of
 * the administrator that wasn't used before. Mzinga's own changes, and people
 * without the role, aren't asked: their rights are checked elsewhere.
 */
export const RequireConfirmation = async (user: any): Promise<void> => {
  if (!IsPrivilegedOn() || !IsAdmin(user)) {
    return;
  }
  const request = current.getStore();
  if (!request) {
    throw ask("This change must come with a request.", {
      needs: "person",
      methods: [],
    });
  }
  request.confirmation = request.confirmation || confirm(request, user);
  await request.confirmation;
};

/** For the message to the administrators, when it is certain. */
export const NotePrivileged = (what: string): void => {
  if (IsPrivilegedOn()) {
    current.getStore()?.done.push(what);
  }
};

const CHANGES = ["create", "update", "delete", "restoreVersion"];

const beforeOperation = async ({ args, operation, req }: any) => {
  if (CHANGES.includes(operation)) {
    await RequireConfirmation(req?.user);
    const request = current.getStore();
    if (request && args?.data?.password) {
      request.hasPassword = true;
    }
  }
  return args;
};

const nameOf = (doc: any): string =>
  String(
    doc?.email ||
      doc?.name ||
      doc?.description ||
      doc?.label ||
      doc?.slug ||
      doc?.id,
  ).slice(0, 100);

/** Names of fields only: an email isn't the place for values. */
/** Follows from another field. */
const DERIVED = ["apiKeyIndex", "keyIndex", "previousKeyIndex"];

const noteChange =
  (slug: string, ignore: string[]) =>
  async ({ collection, doc, operation, previousDoc, req }: any) => {
    if (!IsPrivilegedOn() || !IsAdmin(req?.user)) {
      return doc;
    }
    const isNew = operation === "create";
    const fields = isNew
      ? []
      : Diff(ForOthers(previousDoc, { collection, req }), doc)
          .map(({ field }) => field)
          .filter((field) => ![...ignore, ...DERIVED].includes(field));
    if (!isNew && slug === Slugs.Users && current.getStore()?.hasPassword) {
      fields.push("password");
    }
    const changes = fields.length ? fields.join(", ") : "nothing changed";
    await noteLater(
      req,
      `${isNew ? "Created" : "Changed"} ${nameOf(doc)} in ${slug}${isNew ? "" : `: ${changes}`}`,
    );
    return doc;
  };

const noteDelete =
  (slug: string) =>
  async ({ doc, id, req }: any) => {
    if (IsPrivilegedOn() && IsAdmin(req?.user)) {
      await noteLater(req, `Deleted ${nameOf(doc || { id })} in ${slug}`);
    }
  };

const noteLater = (req: any, what: string) => {
  const request = current.getStore();
  return AfterCommit(req, () => void request?.done.push(what));
};

/** On the built config, once. Does nothing while the setting is off. */
export const AttachPrivilegedHooks = (collections: any[]): void => {
  if (!IsPrivilegedOn()) {
    return;
  }
  const slugs = PrivilegedCollections();
  for (const collection of collections) {
    if (!slugs.includes(collection.slug)) {
      continue;
    }
    const { slug } = collection;
    const hooks = (collection.hooks = collection.hooks || {});
    // First: nothing happens before the confirmation.
    hooks.beforeOperation = [beforeOperation, ...(hooks.beforeOperation || [])];
    hooks.afterChange = [
      ...(hooks.afterChange || []),
      noteChange(slug, SettingsOf(collection)?.ignore || []),
    ];
    hooks.afterDelete = [...(hooks.afterDelete || []), noteDelete(slug)];
  }
};

const MAX_LINES = 20;

/** The body of the communication: one paragraph for each line. */
export const NoticeOf = (
  { req, code, done }: Pick<Current, "req" | "code" | "done">,
  now = new Date(),
) => {
  const who = ActorOf(req.user).label || "An administrator";
  const host = new URL(req.payload.config.serverURL).hostname;
  const ip = req.ip?.replace(/^::ffff:(?=\d+\.)/, "");
  const lines = [
    `${who} did this as an administrator of Mzinga (${host}):`,
    ...done.slice(0, MAX_LINES).map((line) => `• ${line}`),
    ...(done.length > MAX_LINES
      ? [`• and ${done.length - MAX_LINES} more changes`]
      : []),
    `When: ${now.toISOString().slice(0, 19).replace("T", " ")} UTC. From: ${DeviceOf(req.headers?.["user-agent"])}${ip ? `, ${ip}` : ""}.${code === "recovery" ? " Confirmed with a recovery code." : ""}`,
    "You get this message because you are an administrator. If nobody knows about it, act at once: end the sessions of this person and let the account expire. The audit log has the details.",
  ];
  return {
    subject: `Mzinga: administration change by ${who}`,
    body: lines.map((text) => ({ children: [{ text }] })),
  };
};

/** One communication for each request, to everybody with the role. */
const tellAdministrators = async (request: Current): Promise<void> => {
  const payload: Payload = request.req.payload;
  const { docs } = await payload.find({
    collection: Slugs.Users as any,
    where: { roles: { in: [ADMIN_ROLE] } },
    depth: 0,
    pagination: false,
    overrideAccess: true,
  } as any);
  const tos = docs
    .filter((user: any) => !IsExpired(user))
    .map(({ id }: any) => ({ relationTo: Slugs.Users, value: id }));
  if (tos.length) {
    await payload.create({
      collection: Slugs.Communications as any,
      data: { ...NoticeOf(request), tos } as any,
      overrideAccess: true,
    });
  }
};

/**
 * Express middleware, registered last: it keeps the request at hand for every
 * change that it makes, and sends the message when the answer is out.
 */
export const TrackPrivileged = (
  req: any,
  res: Response,
  next: NextFunction,
): void => {
  if (!IsPrivilegedOn()) {
    next();
    return;
  }
  const request: Current = { req, done: [] };
  res.once("close", () => {
    if (request.done.length) {
      // A mail service that doesn't work can't undo the change: it is logged.
      tellAdministrators(request).catch((error) =>
        MZingaLogger.Instance?.error(
          `[PRIVILEGED] Could not tell the administrators about ${request.done.length} changes: ${(error as Error)?.message}`,
        ),
      );
    }
  });
  current.run(request, next);
};

/** For somebody with an app who wants the code by email this time. */
export const SendPrivilegedCode = async (
  req: any,
  res: any,
  next: any,
): Promise<void> => {
  res.set("Cache-Control", "no-store");
  try {
    const { payload, user } = req;
    if (!IsPrivilegedOn() || !IsAdmin(user) || !isPerson(user)) {
      res
        .status(403)
        .json({ errors: [{ message: "Only for administrators." }] });
      return;
    }
    if (!(await waysOf(payload, user)).includes("email")) {
      res
        .status(409)
        .json({ errors: [{ message: "Use a code from your app." }] });
      return;
    }
    await MailCode(payload, SecondStepDeps.store(payload), user, "confirm");
    res.json({ sent: true });
  } catch (error) {
    next(error);
  }
};
