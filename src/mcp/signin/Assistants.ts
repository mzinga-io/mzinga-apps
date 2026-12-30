import { createHash } from "crypto";
import type { Payload } from "mzinga";
import { IsExpired } from "../../accounts/AccountExpiryModel";
import { Slugs } from "../../collections/Slugs";
import { MZingaLogger } from "../../utils/MZingaLogger";
import { MCP_LEVELS, type McpLevel, McpSettings } from "../McpSettings";
import { ASSISTANTS_SLUG } from "./SignInModel";
import {
  LIFETIME_MS,
  type SignInCode,
  type SignInStore,
  type SignInToken,
} from "./SignInStore";

/** `_strategy` of a person whose assistant asks. */
export const ASSISTANT_STRATEGY = "mcp-assistant";
/** Roles for which the level "administration" makes a difference. */
const ADMINISTRATION_ROLES = ["admin", "pipelines-admin"];
const LAST_USED_RESOLUTION_MS = 60_000;

export type Assistant = {
  id: string;
  name: string;
  clientId: string;
  user: string;
  level: McpLevel;
  accountMark?: string;
  lastUsedAt?: string | null;
};

const idOf = (value: any): string =>
  String(value && typeof value === "object" ? value.id : value);

/**
 * The account as the database has it, with what core hides: nothing of it may
 * leave this file.
 */
const rawAccount = async (payload: Payload, id: string): Promise<any> =>
  (payload.db as any).findOne({
    collection: Slugs.Users,
    where: { id: { equals: id } },
    req: { payload },
  });

/**
 * Changes with the password, so a new password disconnects every assistant.
 * People of an external provider have none here.
 */
const markOf = (account: any): string =>
  createHash("sha256")
    .update(`${account?.salt || ""}:${account?.hash || ""}`)
    .digest("hex");

/** Who may open the backoffice may connect an assistant to it. */
export const MayConnect = async (
  payload: Payload,
  user: any,
): Promise<boolean> => {
  const admin = (payload.collections as any)[Slugs.Users].config.access.admin;
  return Boolean(admin && (await admin({ req: { payload, user } })));
};

export const LevelsFor = (user: any): McpLevel[] =>
  MCP_LEVELS.filter(
    (level) =>
      level !== "none" &&
      (level !== "administration" ||
        ADMINISTRATION_ROLES.some((role) => user?.roles?.includes(role))),
  );

export const AccountMark = async (
  payload: Payload,
  user: string,
): Promise<string> => markOf(await rawAccount(payload, user));

const expiry = () => new Date(Date.now() + LIFETIME_MS.refresh).toISOString();

export const CreateAssistant = async (
  payload: Payload,
  code: SignInCode,
): Promise<Assistant | null> => {
  const user = await personOf(payload, code.user, code.accountMark);
  if (!user) {
    return null;
  }
  const { clientId, name, level, accountMark } = code;
  // Without `req`: the audit log then has the person, not the assistant's call.
  return (await payload.create({
    collection: ASSISTANTS_SLUG as any,
    data: {
      name,
      clientId,
      level,
      accountMark,
      user: code.user,
      expiresAt: expiry(),
    } as any,
    depth: 0,
    overrideAccess: true,
    user,
  })) as unknown as Assistant;
};

/** Ends a connection, as when the person does it. */
export const Disconnect = async (
  payload: Payload,
  store: SignInStore,
  id: string,
  reason: string,
): Promise<void> => {
  await store.Forget(id);
  try {
    await payload.delete({
      collection: ASSISTANTS_SLUG as any,
      id,
      overrideAccess: true,
    });
    MZingaLogger.Instance?.warn(
      `[MCP] Assistant ${id} disconnected: ${reason}`,
    );
  } catch {
    // Already gone.
  }
};

/** The person as they are now, or nothing when they can't use Mzinga any more. */
const personOf = async (
  payload: Payload,
  id: string,
  accountMark: string | undefined,
): Promise<any> => {
  const raw = await rawAccount(payload, id);
  if (
    !raw ||
    raw._verified === false ||
    IsExpired(raw) ||
    markOf(raw) !== accountMark
  ) {
    return null;
  }
  const user: any = await payload.findByID({
    collection: Slugs.Users as any,
    id,
    depth: 0,
    overrideAccess: true,
    disableErrors: true,
  });
  if (!user) {
    return null;
  }
  const person = {
    ...user,
    collection: Slugs.Users,
    _strategy: ASSISTANT_STRATEGY,
  };
  return (await MayConnect(payload, person)) ? person : null;
};

const assistantOf = async (
  payload: Payload,
  { assistant, clientId }: SignInToken,
): Promise<Assistant | null> => {
  const doc: any = await payload.findByID({
    collection: ASSISTANTS_SLUG as any,
    id: assistant,
    depth: 0,
    overrideAccess: true,
    showHiddenFields: true,
    disableErrors: true,
  });
  return doc && doc.clientId === clientId
    ? { ...doc, id: String(doc.id), user: idOf(doc.user) }
    : null;
};

const touch = (payload: Payload, { id, lastUsedAt }: Assistant) => {
  const now = Date.now();
  if (now - (lastUsedAt ? Date.parse(lastUsedAt) : 0) < LAST_USED_RESOLUTION_MS)
    return;
  // Straight to the database: no hooks, events or audit entry for each use.
  Promise.resolve(
    (payload.db as any).updateOne({
      collection: ASSISTANTS_SLUG,
      id,
      data: { lastUsedAt: new Date(now).toISOString(), expiresAt: expiry() },
    }),
  ).catch((error) =>
    MZingaLogger.Instance?.warn(
      `[MCP] Could not record the last use of an assistant: ${error?.message}`,
    ),
  );
};

/**
 * Who an assistant works for. Everything is read again for each request, so a
 * removed connection, role or person counts at once.
 */
export const PersonOf = async (
  payload: Payload,
  token: SignInToken | null,
): Promise<{ assistant: Assistant; user: any } | null> => {
  const assistant = token && (await assistantOf(payload, token));
  if (!assistant) {
    return null;
  }
  const user = await personOf(payload, assistant.user, assistant.accountMark);
  if (!user) {
    return null;
  }
  // A person who lost a role can't keep a level that needs it.
  const level = LevelsFor(user).includes(assistant.level)
    ? assistant.level
    : McpSettings.Allows(assistant.level, "content")
      ? "content"
      : "read";
  touch(payload, assistant);
  return { assistant: { ...assistant, level }, user };
};
