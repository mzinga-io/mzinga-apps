import { readSettings } from "@mzinga/plugin-oidc";
import type { NextFunction, Response } from "express";
import type { Payload } from "mzinga";
import type { Endpoint } from "mzinga/config";
import getExtractJWT from "mzinga/dist/auth/getExtractJWT";
import { AuditActions } from "../audit/AuthEvents";
import { RecordAudit } from "../audit/AuditLog";
import { Slugs } from "../collections/Slugs";
import { Disconnect } from "../mcp/signin/Assistants";
import { ASSISTANTS_SLUG } from "../mcp/signin/SignInModel";
import { GetSignInStore } from "../mcp/signin/SignInStore";
import {
  NotePrivileged,
  RequireConfirmation,
} from "../privileged/PrivilegedAccess";
import { MZingaLogger } from "../utils/MZingaLogger";
import {
  DeviceOf,
  type AssistantView,
  SESSIONS_PATH,
  type SessionList,
  type SessionStep,
  type SessionView,
  STEP_CONTEXT,
} from "./SessionModel";
import {
  GetSessionStore,
  ReadToken,
  type SessionRecord,
  SESSIONS_PER_PAGE,
  type SessionStore,
} from "./SessionStore";

/** Only for tests: other stores. */
export const SessionDeps = {
  store: GetSessionStore as (payload: Payload) => SessionStore,
  signIns: GetSignInStore,
};

const MAX_ASSISTANTS = 200;

const from = (req: any): { ip?: string; agent?: string } => ({
  // Node writes an IPv4 address as an IPv6 one when it listens on both.
  ip: req?.ip?.replace(/^::ffff:(?=\d+\.)/, ""),
  agent: req?.headers?.["user-agent"],
});

const cookie = (req: any, name: string): string | null => {
  const part = String(req?.headers?.cookie || "")
    .split(";")
    .map((text) => text.trim())
    .find((text) => text.startsWith(`${name}=`));
  try {
    return part ? decodeURIComponent(part.slice(name.length + 1)) : null;
  } catch {
    return null;
  }
};

/**
 * The token that the request logged in with, by the strategy that took it: a
 * request can carry more than one. API keys have no session.
 */
const tokenOf = (
  req: any,
): { token: string; method: "external" | "unknown" } | null => {
  const strategy = String(req.user?._strategy || "");
  const bearer = /^Bearer\s+(.+)$/i.exec(req.headers?.authorization || "")?.[1];
  let token: string | null | undefined;
  if (strategy === "api-key") {
    return null;
  }
  if (strategy === "local-jwt") {
    token = getExtractJWT(req.payload.config)(req);
    return token ? { token, method: "unknown" } : null;
  }
  if (strategy === `${Slugs.Users}-oidc`) {
    token = cookie(req, readSettings(process.env).cookieName);
  } else if (strategy === `${Slugs.Users}-oidc-bearer`) {
    token = bearer;
  }
  return token ? { token: token.trim(), method: "external" } : null;
};

const isPerson = (user: any): boolean => user?.collection === Slugs.Users;

/**
 * Express middleware, registered after the authentication: a login whose
 * session was ended continues as anonymous. Read for each request, so an ended
 * session is over at once on every instance.
 */
export const RequireOpenSession = async (
  req: any,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  const login = isPerson(req?.user) ? tokenOf(req) : null;
  if (!login) {
    next();
    return;
  }
  try {
    const store = SessionDeps.store(req.payload);
    const { ip, agent } = from(req);
    const session = await store.Of({
      user: String(req.user.id),
      token: ReadToken(login.token),
      method: login.method,
      ip,
      agent,
    });
    if (session) {
      req.mzingaSession = session._id;
      store
        .Seen(session, ip)
        .catch((error) =>
          MZingaLogger.Instance?.warn(
            `[SESSIONS] Could not record the last use: ${error?.message}`,
          ),
        );
    } else {
      req.user = null;
    }
  } catch (error) {
    MZingaLogger.Instance?.error(
      `[SESSIONS] Could not check a session: ${(error as Error)?.message}`,
    );
    res
      .status(503)
      .json({ errors: [{ message: "Mzinga can't check your login now." }] });
    return;
  }
  next();
};

/** Core calls it with the token of a new login. */
export const OpenSession = async ({ req, token, user }: any) => {
  if (token) {
    const { _id } = await SessionDeps.store(req.payload).Open({
      user: String(user.id),
      token: ReadToken(token),
      method: "password",
      step: req.context?.[STEP_CONTEXT] as SessionStep,
      ...from(req),
    });
    req.mzingaSession = _id;
  }
  return user;
};

/** Core calls it with the token that takes the place of the old one. */
export const RenewSession = async ({ req, res, token }: any) => {
  const old = isPerson(req.user) ? tokenOf(req) : null;
  if (!old || !token) {
    return;
  }
  const store = SessionDeps.store(req.payload);
  const next = ReadToken(token);
  try {
    if (!(await store.Renew(ReadToken(old.token).hash, next))) {
      await store.Open({
        user: String(req.user.id),
        token: next,
        method: old.method,
        ...from(req),
      });
    }
  } catch (error) {
    // Nobody may get a token that belongs to no session.
    res?.removeHeader?.("Set-Cookie");
    throw error;
  }
};

/** A logout ends the session itself, not only the cookie in this browser. */
export const EndSessionAtLogout = async ({ req }: any) => {
  if (req.mzingaSession && isPerson(req.user)) {
    await SessionDeps.store(req.payload).End(
      req.mzingaSession,
      String(req.user.id),
    );
  }
};

/** Key in the request context: the accounts whose password changes. */
const PASSWORDS_CONTEXT = "mzingaSessionPasswords";

/**
 * `beforeValidate` of the users, after the rules for passwords. Core takes the
 * password out of the data before the hooks that run after the change.
 */
export const NoteNewPassword = ({ data, operation, originalDoc, req }: any) => {
  if (
    operation === "update" &&
    typeof data?.password === "string" &&
    data.password
  ) {
    req.context = req.context || {};
    const ids: Set<string> = (req.context[PASSWORDS_CONTEXT] =
      req.context[PASSWORDS_CONTEXT] || new Set<string>());
    ids.add(String(originalDoc.id));
  }
  return data;
};

/**
 * `afterChange` of the users: a new password ends every other session of the
 * person, whoever set it. The browser in which the person set it stays logged
 * in. Assistants stop by themselves: they belong to the password of their day.
 */
export const EndSessionsAfterNewPassword = async ({ doc, req }: any) => {
  const ids: Set<string> | undefined = req.context?.[PASSWORDS_CONTEXT];
  const id = String(doc.id);
  if (ids?.delete(id)) {
    const isOwn = isPerson(req.user) && String(req.user.id) === id;
    await SessionDeps.store(req.payload).EndAll(
      id,
      isOwn ? req.mzingaSession : undefined,
    );
  }
  return doc;
};

/** The token that the answer to this request sets as cookie. */
const newTokenOf = (req: any): string | null => {
  const name = `${req.payload.config.cookiePrefix}-token`;
  const cookies = [req.res?.getHeader?.("Set-Cookie") ?? []].flat();
  const found = cookies
    .map(String)
    .reverse()
    .find((text) => text.startsWith(`${name}=`));
  return found ? cookie({ headers: { cookie: found } }, name) : null;
};

/**
 * The same after a reset with the link of the email, which has no hooks. Core
 * logs the person in with it, so that login gets its session first.
 */
export const EndSessionsAfterReset = async ({ event, req, user }: any) => {
  if (event !== "passwordReset" || !user) {
    return;
  }
  const store = SessionDeps.store(req.payload);
  const id = String(user.id);
  const token = newTokenOf(req);
  const opened = token
    ? await store.Open({
        user: id,
        token: ReadToken(token),
        method: "unknown",
        ...from(req),
      })
    : null;
  await store.EndAll(id, opened?._id);
};

export const ForgetSessions = async ({ id, req }: any) => {
  await SessionDeps.store(req.payload).Forget(String(id));
};

const fail = (res: Response, status: number, message: string) => {
  res.status(status).json({ errors: [{ message }] });
};

type Caller = { isAdmin: boolean; own: string | null; user: any };

/** A person who logged in, or an administrator, which can be an API client. */
const callerOf = (req: any, res: Response): Caller | null => {
  const { user } = req;
  if (!user) {
    fail(res, 401, "Log in first.");
    return null;
  }
  const isAdmin = Boolean(user.roles?.includes("admin"));
  const own =
    isPerson(user) && user._strategy !== "api-key" ? String(user.id) : null;
  if (!own && !isAdmin) {
    fail(res, 403, "Log in as a person to see your sessions.");
    return null;
  }
  return { isAdmin, own, user };
};

const text = (value: unknown): string =>
  typeof value === "string" ? value.trim().slice(0, 100) : "";

/** Whom the request is about; `undefined` is everybody. Others: admins only. */
const personAsked = (
  { isAdmin, own }: Caller,
  res: Response,
  { user, everybody }: { user: string; everybody: boolean },
): { user: string | undefined } | null => {
  if (!isAdmin && (everybody || (user && user !== own))) {
    fail(res, 403, "Only administrators see the sessions of others.");
    return null;
  }
  if (everybody) {
    return { user: undefined };
  }
  if (!user && !own) {
    fail(res, 400, "Name a user, or ask for everybody.");
    return null;
  }
  return { user: user || (own as string) };
};

const emailsOf = async (payload: Payload, ids: string[]) => {
  const { docs } = await payload.find({
    collection: Slugs.Users as any,
    where: { id: { in: Array.from(new Set(ids)) } },
    depth: 0,
    limit: 0,
    pagination: false,
    overrideAccess: true,
  } as any);
  return new Map(docs.map((doc: any) => [String(doc.id), doc.email as string]));
};

const assistantsOf = async (
  payload: Payload,
  user: string | undefined,
  limit = MAX_ASSISTANTS,
): Promise<any[]> => {
  if (!(payload.collections as any)?.[ASSISTANTS_SLUG]) {
    return [];
  }
  const { docs } = await payload.find({
    collection: ASSISTANTS_SLUG as any,
    where: user ? { user: { equals: user } } : {},
    depth: 0,
    limit,
    pagination: false,
    overrideAccess: true,
  } as any);
  return docs;
};

const iso = (date: Date) => new Date(date).toISOString();

const list = async (req: any, res: Response) => {
  const caller = callerOf(req, res);
  const asked =
    caller &&
    personAsked(caller, res, {
      user: text(req.query?.user),
      everybody: req.query?.everybody === "true",
    });
  if (!asked) {
    return;
  }
  const page = Math.min(
    10_000,
    Math.max(1, Math.floor(Number(req.query?.page)) || 1),
  );
  const store = SessionDeps.store(req.payload);
  const [{ sessions, total }, assistants] = await Promise.all([
    store.List(asked.user, page),
    assistantsOf(req.payload, asked.user),
  ]);
  const emails = await emailsOf(req.payload, [
    ...sessions.map(({ user }) => user),
    ...assistants.map(({ user }) => String(user)),
  ]);
  const person = (id: string) => ({ id, email: emails.get(id) });
  const view = (session: SessionRecord): SessionView => ({
    id: session._id,
    user: person(session.user),
    method: session.method,
    ...(session.step ? { step: session.step } : {}),
    startedAt: iso(session.startedAt),
    lastSeenAt: iso(session.seenAt),
    endsAt: session.hasEnd ? iso(session.expiresAt) : null,
    ip: session.ip,
    ...(session.lastIp && session.lastIp !== session.ip
      ? { lastIp: session.lastIp }
      : {}),
    device: DeviceOf(session.agent),
    isCurrent: session._id === req.mzingaSession,
  });
  res.json({
    sessions: sessions.map(view),
    total,
    page,
    pages: Math.max(1, Math.ceil(total / SESSIONS_PER_PAGE)),
    assistants: assistants.map((doc): AssistantView => ({
      id: String(doc.id),
      user: person(String(doc.user)),
      name: doc.name,
      level: doc.level,
      startedAt: doc.createdAt,
      lastSeenAt: doc.lastUsedAt || null,
    })),
  } satisfies SessionList);
};

const audit = (
  req: any,
  caller: Caller,
  action: string,
  user: string | undefined,
  details: Record<string, unknown>,
) =>
  RecordAudit(
    req.payload,
    {
      action,
      collection: Slugs.Users,
      ...(user ? { documentId: user } : {}),
      administration: user !== caller.own,
      details,
    },
    { req, user: caller.user },
  );

const end = async (req: any, res: Response) => {
  const caller = callerOf(req, res);
  if (!caller) {
    return;
  }
  const id = text(req.params.id);
  const store = SessionDeps.store(req.payload);
  // The own ones first: only those of others need an administrator.
  let user = caller.own && (await store.End(id, caller.own));
  if (!user && caller.isAdmin) {
    await RequireConfirmation(caller.user);
    user = await store.End(id);
    if (user) {
      NotePrivileged(`Ended a session of user ${user}`);
    }
  }
  if (!user) {
    fail(res, 404, "This session is over already.");
    return;
  }
  await audit(req, caller, AuditActions.SessionEnded, user, { session: id });
  res.json({ message: "The session is over." });
};

/** Body: `user` or `everybody` for administrators, `keepThisOne`. */
const endAll = async (req: any, res: Response) => {
  const caller = callerOf(req, res);
  const body = (req.body || {}) as Record<string, unknown>;
  const asked =
    caller &&
    personAsked(caller, res, {
      user: text(body.user),
      everybody: body.everybody === true,
    });
  if (!asked) {
    return;
  }
  const { payload } = req;
  const ofOthers = asked.user !== caller.own;
  if (ofOthers) {
    await RequireConfirmation(caller.user);
  }
  const sessions = await SessionDeps.store(payload).EndAll(
    asked.user,
    body.keepThisOne === true ? req.mzingaSession : undefined,
  );
  // An assistant has the access of the person, too.
  let assistants = 0;
  for (const { id } of await assistantsOf(payload, asked.user, 0)) {
    await Disconnect(
      payload,
      SessionDeps.signIns(payload),
      String(id),
      "all sessions ended",
    );
    assistants += 1;
  }
  await audit(req, caller, AuditActions.AllSessionsEnded, asked.user, {
    sessions,
    assistants,
    ...(asked.user ? {} : { everybody: true }),
  });
  if (ofOthers) {
    NotePrivileged(
      `Ended all sessions of ${asked.user ? `user ${asked.user}` : "everybody"}`,
    );
  }
  res.json({ sessions, assistants });
};

const handle =
  (handler: (req: any, res: Response) => Promise<unknown>) =>
  async (req: any, res: any, next: any) => {
    res.set("Cache-Control", "no-store");
    try {
      await handler(req, res);
    } catch (error) {
      next(error);
    }
  };

/** Under `/api/users`, before core's own addresses. */
export const SessionEndpoints: Endpoint[] = [
  { path: SESSIONS_PATH, method: "get", handler: handle(list) },
  { path: `${SESSIONS_PATH}/end-all`, method: "post", handler: handle(endAll) },
  { path: `${SESSIONS_PATH}/:id/end`, method: "post", handler: handle(end) },
];
