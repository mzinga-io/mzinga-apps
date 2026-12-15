import type { CollectionConfig } from "mzinga/types";
import { Slugs } from "../collections/Slugs";
import {
  AUDIT_ACTION_CONTEXT,
  AUDIT_DETAILS_CONTEXT,
  AUDIT_LOG_SLUG,
  Diff,
  RecordAudit,
} from "./AuditLog";

/**
 * Administration collections whose changes are recorded (decision AO1). For
 * `users` only role assignments are recorded.
 */
export const AuditedCollections = (): Record<string, { only?: string[] }> => ({
  [Slugs.Roles]: {},
  [Slugs.ApiClients]: {},
  [Slugs.AccessRules]: {},
  [Slugs.AdminWebHooks]: {},
  [Slugs.EventSubscriptions]: {},
  [Slugs.AdminDBIndexes]: {},
  [Slugs.GetCollections()]: {},
  [Slugs.Users]: { only: ["roles"] },
});

const MARK = Symbol.for("mzinga.audit");

const fromContext = (args: { context?: any; req?: any }, key: string) =>
  args.context?.[key] ?? args.req?.context?.[key];

export const CreateAfterChange =
  (slug: string, only?: string[]) => async (args: any) => {
    const { doc, previousDoc, operation, req } = args;
    const changes =
      operation === "create"
        ? Diff(undefined, doc, only)
        : Diff(previousDoc, doc, only);
    if (only && !changes.length) {
      return doc;
    }
    if (
      operation === "update" &&
      !changes.length &&
      !fromContext(args, AUDIT_ACTION_CONTEXT)
    ) {
      return doc;
    }
    await RecordAudit(
      req?.payload,
      {
        action: fromContext(args, AUDIT_ACTION_CONTEXT) || operation,
        collection: slug,
        documentId: doc?.id,
        changes,
        details: fromContext(args, AUDIT_DETAILS_CONTEXT),
      },
      { req, context: args.context },
    );
    return doc;
  };

export const CreateAfterDelete =
  (slug: string, only?: string[]) => async (args: any) => {
    const { doc, id, req } = args;
    await RecordAudit(
      req?.payload,
      {
        action: "delete",
        collection: slug,
        documentId: doc?.id ?? id,
        changes: only ? Diff(doc, undefined, only) : undefined,
      },
      { req, context: args.context },
    );
  };

const appendOnce = (list: unknown, hook: any) => {
  const hooks = Array.isArray(list) ? list : [];
  return hooks.some((h) => h?.[MARK]) ? hooks : [...hooks, hook];
};

/** Adds the audit hooks to the administration collections of the built config. */
export const AttachAuditHooks = <T extends CollectionConfig>(
  collections: T[],
): T[] => {
  const audited = AuditedCollections();
  for (const collection of collections) {
    const settings = audited[collection.slug];
    if (!settings || collection.slug === AUDIT_LOG_SLUG) {
      continue;
    }
    const afterChange = Object.assign(
      CreateAfterChange(collection.slug, settings.only),
      { [MARK]: true },
    );
    const afterDelete = Object.assign(
      CreateAfterDelete(collection.slug, settings.only),
      { [MARK]: true },
    );
    collection.hooks = collection.hooks || {};
    collection.hooks.afterChange = appendOnce(
      collection.hooks.afterChange,
      afterChange,
    );
    collection.hooks.afterDelete = appendOnce(
      collection.hooks.afterDelete,
      afterDelete,
    );
  }
  return collections;
};
