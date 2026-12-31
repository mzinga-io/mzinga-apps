import { ACCOUNT_EXPIRY_FIELD } from "../accounts/AccountExpiryModel";
import type { CollectionConfig } from "mzinga/types";
import { Slugs } from "../collections/Slugs";
import { DefinitionChanges } from "../customizations/DefinitionDiff";
import {
  AUDIT_ACTION_CONTEXT,
  AUDIT_DETAILS_CONTEXT,
  AUDIT_OWN_PASSWORD_CONTEXT,
  AUDIT_LOG_SLUG,
  Diff,
  RecordAudit,
} from "./AuditLog";
import type { AuditChange } from "./AuditLog";
import { ForOthers } from "../removedFields/RemovedFields";
import { AreReadsAudited, CreateAfterRead } from "./AuditReads";
import { AuditActions, CreateAfterAuthEvent } from "./AuthEvents";

export type AuditSettings = {
  /** Fields to record; every field when missing. A change to others only gives no entry. */
  only?: string[];
  /**
   * Fields recorded with their values; every field when missing. The others
   * are recorded by name: content can hold personal data, and an entry can't
   * be corrected or erased.
   */
  values?: string[];
  /** Fields that don't count as a change: Mzinga writes them by itself. */
  ignore?: string[];
  /** Whether a change is an administration action (AO7). */
  administration?: (operation: string, changes: AuditChange[]) => boolean;
  /** Details added to the entry, from the document before and after the change. */
  details?: (before: any, after: any) => Record<string, unknown> | undefined;
};

/** What a custom entity definition consists of, enough to create it again. */
const DEFINITION_FIELDS = ["name", "slug", "jsonDefinition", "_status"];

/**
 * Recorded values are cut at 300 characters, too short for a definition: the
 * entry of a change lists what changed in it, and the entry of a deletion
 * keeps the whole definition, so that it can be restored.
 */
const DefinitionDetails = (before: any, after: any) => {
  if (!after) {
    return {
      definition: Object.fromEntries(
        DEFINITION_FIELDS.map((field) => [field, before?.[field]]).filter(
          ([, value]) => value !== undefined,
        ),
      ),
    };
  }
  const definitionChanges = before
    ? DefinitionChanges(before.jsonDefinition?.json, after.jsonDefinition?.json)
    : [];
  return definitionChanges.length ? { definitionChanges } : undefined;
};

/** Written by a login, a failed login or a password reset, never by a person. */
const ACCOUNT_STATE_FIELDS = [
  "hash",
  "lockUntil",
  "loginAttempts",
  "oidcLastSync",
  "resetPasswordExpiration",
  "resetPasswordToken",
  "salt",
  "_verificationToken",
];

const ACCOUNT_RIGHTS_FIELDS = new Set([
  "roles",
  "apiKey",
  "enableAPIKey",
  ACCOUNT_EXPIRY_FIELD,
]);

/** Administration collections (decision AO1): recorded with values. */
export const AuditedCollections = (): Record<string, AuditSettings> => ({
  [Slugs.Roles]: {},
  [Slugs.ApiClients]: {},
  [Slugs.AccessRules]: {},
  // Which assistant works for whom.
  [Slugs.McpAssistants]: {},
  [Slugs.EventSubscriptions]: {},
  [Slugs.AdminDBIndexes]: {},
  [Slugs.Pipelines]: {},
  // Secret values are taken out before any hook that sees the document.
  [Slugs.PipelineCredentials]: {},
  // The scheduler stores the time of each run.
  [Slugs.ScheduledTasks]: { ignore: ["lastExecution"] },
  [Slugs.GetCollections()]: {},
  [Slugs.CustomEntities]: {
    only: DEFINITION_FIELDS,
    details: DefinitionDetails,
  },
  // Accounts and their rights are administration, a new phone number isn't.
  [Slugs.Users]: {
    values: ["roles", "enableAPIKey", ACCOUNT_EXPIRY_FIELD],
    administration: (operation, changes) =>
      operation !== "update" ||
      changes.some(({ field }) => ACCOUNT_RIGHTS_FIELDS.has(field)),
  },
});

/** Every other collection (decision AO7). `_status` says that it was published. */
const CONTENT: AuditSettings = {
  values: ["_status"],
  administration: () => false,
};

/** Mzinga's own technical records, and the audit log itself. */
export const NOT_AUDITED = new Set<string>([
  AUDIT_LOG_SLUG,
  "admin-instances",
  "payload-migrations",
  "payload-preferences",
]);

export const SettingsOf = (collection: {
  auth?: unknown;
  slug: string;
}): AuditSettings | undefined => {
  if (NOT_AUDITED.has(collection.slug)) {
    return undefined;
  }
  const settings = AuditedCollections()[collection.slug] || CONTENT;
  return collection.auth
    ? {
        ...settings,
        ignore: [...(settings.ignore || []), ...ACCOUNT_STATE_FIELDS],
      }
    : settings;
};

const MARK = Symbol.for("mzinga.audit");

const fromContext = (args: { context?: any; req?: any }, key: string) =>
  args.context?.[key] ?? args.req?.context?.[key];

const MergeDetails = (
  args: any,
  own: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined => {
  const given = fromContext(args, AUDIT_DETAILS_CONTEXT);
  return given || own ? { ...own, ...given } : undefined;
};

/** The changes as recorded: without ignored fields, values only where wanted. */
const Changes = (before: any, after: any, settings: AuditSettings) =>
  Diff(before, after, settings.only)
    .filter(({ field }) => !settings.ignore?.includes(field))
    .map((change) =>
      !settings.values || settings.values.includes(change.field)
        ? change
        : { field: change.field },
    );

/** Key in the request context: ids of the accounts whose password changes. */
const PASSWORDS_CONTEXT = "mzingaAuditPasswords";

/**
 * Core takes the password out of the data before the hooks that run after the
 * change, so it is noted here.
 */
export const NotePassword = ({ data, operation, originalDoc, req }: any) => {
  if (
    operation === "update" &&
    typeof data?.password === "string" &&
    data.password &&
    req
  ) {
    req.context = req.context || {};
    const ids: Set<string> = (req.context[PASSWORDS_CONTEXT] =
      req.context[PASSWORDS_CONTEXT] || new Set<string>());
    ids.add(`${originalDoc?.id}`);
  }
  return data;
};

/** The person who sets a new password at login isn't `req.user` yet. */
const atLogin = (slug: string, args: any) =>
  fromContext(args, AUDIT_OWN_PASSWORD_CONTEXT)
    ? {
        user: { id: args.doc.id, email: args.doc.email, collection: slug },
      }
    : {};

const RecordPassword = async (slug: string, args: any) => {
  const { doc, req } = args;
  const ids: Set<string> | undefined = req?.context?.[PASSWORDS_CONTEXT];
  if (!ids?.delete(`${doc?.id}`)) {
    return;
  }
  const own =
    "user" in atLogin(slug, args) ||
    (req.user?.collection === slug && String(req.user.id) === String(doc.id));
  await RecordAudit(
    req.payload,
    {
      action: AuditActions.PasswordChanged,
      collection: slug,
      documentId: doc.id,
      // Setting someone else's password is administration.
      administration: !own,
    },
    {
      req,
      context: args.context,
      ...atLogin(slug, args),
    },
  );
};

export const CreateAfterChange =
  (slug: string, settings: AuditSettings = {}) =>
  async (args: any) => {
    const { doc, previousDoc, operation, req } = args;
    // `doc` has no removed fields: without this, each save would "remove" them.
    const before =
      operation === "create" ? undefined : ForOthers(previousDoc, args);
    const changes = Changes(before, doc, settings);
    const named = fromContext(args, AUDIT_ACTION_CONTEXT);
    if (changes.length || named || (operation === "create" && !settings.only)) {
      const administration =
        Boolean(named) ||
        (settings.administration?.(operation, changes) ?? true);
      await RecordAudit(
        req?.payload,
        {
          action: named || operation,
          collection: slug,
          documentId: doc?.id,
          administration,
          // The fields of new content say nothing that the record doesn't.
          changes:
            operation === "create" && settings.values
              ? changes.filter((change) => "to" in change)
              : changes,
          details: MergeDetails(args, settings.details?.(before, doc)),
        },
        { req, context: args.context, ...atLogin(slug, args) },
      );
    }
    await RecordPassword(slug, args);
    return doc;
  };

export const CreateAfterDelete =
  (slug: string, settings: AuditSettings = {}) =>
  async (args: any) => {
    const { doc, id, req } = args;
    await RecordAudit(
      req?.payload,
      {
        action: "delete",
        collection: slug,
        documentId: doc?.id ?? id,
        administration: settings.administration?.("delete", []) ?? true,
        changes: settings.only
          ? Diff(doc, undefined, settings.only)
          : undefined,
        details: MergeDetails(args, settings.details?.(doc, undefined)),
      },
      { req, context: args.context },
    );
  };

const appendOnce = (list: unknown, hook: any) => {
  const hooks = Array.isArray(list) ? list : [];
  return hooks.some((h) => h?.[MARK])
    ? hooks
    : [...hooks, Object.assign(hook, { [MARK]: true })];
};

/**
 * Adds the audit hooks to every collection of the built config, except
 * Mzinga's own technical records (decision AO7).
 */
export const AttachAuditHooks = <T extends CollectionConfig>(
  collections: T[],
): T[] => {
  for (const collection of collections) {
    const settings = SettingsOf(collection);
    if (!settings) {
      continue;
    }
    const { slug } = collection;
    const hooks = (collection.hooks = collection.hooks || {}) as Record<
      string,
      unknown
    >;
    hooks.afterChange = appendOnce(
      hooks.afterChange,
      CreateAfterChange(slug, settings),
    );
    hooks.afterDelete = appendOnce(
      hooks.afterDelete,
      CreateAfterDelete(slug, settings),
    );
    if (AreReadsAudited()) {
      hooks.afterOperation = appendOnce(
        hooks.afterOperation,
        CreateAfterRead(slug),
      );
    }
    if (collection.auth) {
      hooks.beforeChange = appendOnce(hooks.beforeChange, (args: any) =>
        NotePassword(args),
      );
      hooks.afterAuthEvent = appendOnce(
        hooks.afterAuthEvent,
        CreateAfterAuthEvent(),
      );
    }
  }
  return collections;
};
