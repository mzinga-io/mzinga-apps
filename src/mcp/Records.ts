import type { PayloadRequest } from "mzinga/types";
import { AUDIT_LOG_SLUG } from "../audit/AuditLog";
import { NOT_AUDITED } from "../audit/AuditHooks";
import { Slugs } from "../collections/Slugs";
import { FieldsIn } from "../utils/FieldsIn";
import { Refusal } from "./Refusal";

/** Collections that have their own tools, which hide what must stay hidden. */
const OWN_TOOLS: Record<string, string> = {
  [Slugs.Roles]: "list_roles",
  [Slugs.AccessRules]: "list_access_rules",
  [Slugs.EventSubscriptions]: "list_event_subscriptions",
  [Slugs.CustomEntities]: "list_custom_entities",
  [Slugs.Pipelines]: "list_pipelines",
  [Slugs.PipelineCredentials]: "list_pipeline_credentials",
  [AUDIT_LOG_SLUG]: "read_audit_log",
};

/** Logins: a person changes them in the backoffice (MCP6). */
const ONLY_READ: string[] = [Slugs.ApiClients, Slugs.McpAssistants];

/** Changed with a preview and the level "administration" (MCP5). */
const ADMINISTRATION: string[] = [
  Slugs.Users,
  Slugs.Organizations,
  Slugs.Projects,
  Slugs.Environments,
  Slugs.Assets,
  Slugs.AdminDBIndexes,
  Slugs.ScheduledTasks,
  // Saving one sends an email.
  Slugs.Communications,
  Slugs.Plugins.FormSubmissions,
];

export type RecordKind = "content" | "administration" | "read-only";

const NOT_HERE =
  "Not found, or not available to this caller. Use list_collections for the names.";

export const KindOfCollection = (slug: string): RecordKind =>
  ONLY_READ.includes(slug)
    ? "read-only"
    : slug === Slugs.GetCollections() || ADMINISTRATION.includes(slug)
      ? "administration"
      : "content";

/** The configuration of a collection that the general tools may touch. */
export const CollectionOf = (req: PayloadRequest, slug: string): any => {
  if (Object.hasOwn(OWN_TOOLS, slug)) {
    throw new Refusal(`This collection has its own tools: ${OWN_TOOLS[slug]}.`);
  }
  const collections = req.payload.collections as any;
  if (!Object.hasOwn(collections, slug) || NOT_AUDITED.has(slug)) {
    throw new Refusal(NOT_HERE);
  }
  return collections[slug].config;
};

export const HasDrafts = (config: any): boolean =>
  Boolean(config.versions?.drafts);

/** Fields that core adds, and values that nobody may see or search for. */
const SECRET_FIELDS = [
  "password",
  "hash",
  "salt",
  "apiKey",
  "apiKeyIndex",
  "enableAPIKey",
  "resetPasswordToken",
  "resetPasswordExpiration",
  "_verificationToken",
  "loginAttempts",
  "lockUntil",
];

const hiddenIn = (fields: any[], found: Set<string>) => {
  for (const field of FieldsIn(fields)) {
    if (field.hidden && field.name) {
      found.add(field.name);
    }
    hiddenIn(field.fields || [], found);
    (field.blocks || []).forEach((block: any) => hiddenIn(block.fields, found));
  }
};

/** Names that no search may use, on any collection: a search can follow relations. */
const hiddenNames = (req: PayloadRequest): Set<string> => {
  const found = new Set(SECRET_FIELDS);
  for (const { config } of Object.values(req.payload.collections as any) as {
    config?: any;
  }[]) {
    hiddenIn(config?.fields || [], found);
  }
  return found;
};

const pathsIn = (where: any): string[] => {
  if (!where || typeof where !== "object" || Array.isArray(where)) {
    throw new Refusal(
      'where must be an object, for example {"title":{"like":"spring"}}.',
    );
  }
  return Object.entries(where).flatMap(([key, value]) =>
    ["and", "or"].includes(key.toLowerCase())
      ? (Array.isArray(value) ? value : [value]).flatMap(pathsIn)
      : [key],
  );
};

/** Whoever can search a hidden field can guess its value, letter by letter. */
export const CheckSearch = (
  req: PayloadRequest,
  where: unknown,
  sort?: string,
) => {
  const hidden = hiddenNames(req);
  const paths = [
    ...(where === undefined ? [] : pathsIn(where)),
    ...(sort ? [sort.replace(/^-/, "")] : []),
  ];
  if (
    paths.some((path) => path.split(/\.|__/).some((name) => hidden.has(name)))
  ) {
    throw new Refusal("This field can't be used to search or sort.");
  }
};

/** Without the fields of logins, also the ones that their owner may see. */
export const View = (config: any, doc: Record<string, any>) =>
  config.auth
    ? Object.fromEntries(
        Object.entries(doc).filter(([key]) => !SECRET_FIELDS.includes(key)),
      )
    : doc;

const SYSTEM_FIELDS = ["id", "_status", "createdAt", "updatedAt"];

/** Core drops what it doesn't know without a word: better to say it. */
export const CheckFields = (config: any, data: Record<string, any>) => {
  const names = new Set(FieldsIn(config.fields).map(({ name }) => name));
  for (const key of Object.keys(data)) {
    if (config.auth && [...SECRET_FIELDS, "email"].includes(key)) {
      throw new Refusal(
        `${key}: logins aren't changed here. A person does it in the backoffice.`,
      );
    }
    if (SYSTEM_FIELDS.includes(key)) {
      throw new Refusal(
        key === "_status"
          ? "_status: use publish_document to publish or unpublish."
          : `${key}: Mzinga sets it.`,
      );
    }
    if (!names.has(key)) {
      throw new Refusal(
        "One of the fields doesn't exist. describe_collection has the fields.",
      );
    }
  }
};

/** Whether the caller may do it, from the access of the collection and its rules. */
export const CheckAccess = async (
  req: PayloadRequest,
  config: any,
  operation: "create" | "update" | "delete",
  id?: string,
  data?: Record<string, any>,
) => {
  const result = await config.access[operation]?.({ req, id, data });
  const isAllowed =
    result && typeof result === "object" && id
      ? (
          await req.payload.find({
            collection: config.slug,
            where: { and: [{ id: { equals: id } }, result] },
            depth: 0,
            limit: 1,
            overrideAccess: true,
          } as any)
        ).docs.length > 0
      : Boolean(result);
  if (!isAllowed) {
    throw new Refusal("Your roles don't allow this.");
  }
};
