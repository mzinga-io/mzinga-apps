import type { CollectionConfig } from "mzinga/types";
import { Slugs } from "../collections/Slugs";
import { DefinitionChanges } from "../customizations/DefinitionDiff";
import {
  AUDIT_ACTION_CONTEXT,
  AUDIT_DETAILS_CONTEXT,
  AUDIT_LOG_SLUG,
  Diff,
  RecordAudit,
} from "./AuditLog";

export type AuditSettings = {
  /** Fields to record; every field when missing. */
  only?: string[];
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

/**
 * Administration collections whose changes are recorded (decision AO1). For
 * `users` only role assignments are recorded.
 */
export const AuditedCollections = (): Record<string, AuditSettings> => ({
  [Slugs.Roles]: {},
  [Slugs.ApiClients]: {},
  [Slugs.AccessRules]: {},
  [Slugs.EventSubscriptions]: {},
  [Slugs.AdminDBIndexes]: {},
  [Slugs.Pipelines]: {},
  // Secret values are taken out before any hook that sees the document.
  [Slugs.PipelineCredentials]: {},
  [Slugs.GetCollections()]: {},
  [Slugs.CustomEntities]: {
    only: DEFINITION_FIELDS,
    details: DefinitionDetails,
  },
  [Slugs.Users]: { only: ["roles"] },
});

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

export const CreateAfterChange =
  (slug: string, only?: string[], details?: AuditSettings["details"]) =>
  async (args: any) => {
    const { doc, previousDoc, operation, req } = args;
    const changes =
      operation === "create"
        ? Diff(undefined, doc, only)
        : Diff(previousDoc, doc, only);
    if (only && !changes.length && !fromContext(args, AUDIT_ACTION_CONTEXT)) {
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
        details: MergeDetails(
          args,
          details?.(operation === "create" ? undefined : previousDoc, doc),
        ),
      },
      { req, context: args.context },
    );
    return doc;
  };

export const CreateAfterDelete =
  (slug: string, only?: string[], details?: AuditSettings["details"]) =>
  async (args: any) => {
    const { doc, id, req } = args;
    await RecordAudit(
      req?.payload,
      {
        action: "delete",
        collection: slug,
        documentId: doc?.id ?? id,
        changes: only ? Diff(doc, undefined, only) : undefined,
        details: MergeDetails(args, details?.(doc, undefined)),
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
      CreateAfterChange(collection.slug, settings.only, settings.details),
      { [MARK]: true },
    );
    const afterDelete = Object.assign(
      CreateAfterDelete(collection.slug, settings.only, settings.details),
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
