import type { Response } from "express";
import type { Endpoint } from "mzinga/config";
import type { PayloadRequest } from "mzinga/types";
import {
  AUDIT_ACTION_CONTEXT,
  AUDIT_DETAILS_CONTEXT,
  AUDIT_LOG_SLUG,
} from "../audit/AuditLog";
import { CUSTOM_ENTITIES_SLUG } from "../customizations/CustomEntitiesConstants";
import {
  type DefinitionChange,
  DefinitionImpacts,
  type FieldImpact,
  PublicChange,
} from "../customizations/DefinitionDiff";
import {
  StateOf,
  ToDefinitionVersion,
} from "../customizations/DefinitionStatus";
import { NeedsRestart } from "../customizations/LiveCustomEntities";
import {
  RefuseIfReferenced,
  ValidateDefinition,
} from "../customizations/ValidateDefinition";
import { LoadAliveInstances } from "../operations/InstanceHeartbeat";
import { SlugUtils } from "../utils/SlugUtils";
import {
  CheckIfMatch,
  ETagOf,
  Fail,
  IntParam,
  MANAGEMENT_PREFIX,
  RequireAdmin,
  SendError,
  StringParam,
} from "./ManagementApi";

/** Custom entity definitions (implementation plan Phase 5). */
export const ENTITIES = `${MANAGEMENT_PREFIX}/entities`;

/** Newest deletions looked at when listing what can be restored. */
const MAX_DELETIONS = 200;

type StoredDeletion = {
  name?: string;
  slug?: string;
  jsonDefinition?: { json?: Record<string, any> };
  _status?: "draft" | "published";
};

type Deletion = {
  entryId: string;
  slug: string;
  deletedAt: string;
  deletedBy: string | null;
  definition: StoredDeletion;
};

/**
 * Local API options for a write made on behalf of the caller. The child
 * request keeps the caller's query (`restart=true`) and gets its own context.
 */
export const LocalWrite = (
  req: PayloadRequest,
  context: Record<string, unknown> = {},
) => ({
  user: req.user,
  overrideAccess: false,
  depth: 0,
  req: Object.assign(Object.create(req), {
    context: { ...(req.context || {}) },
  }) as PayloadRequest,
  context,
});

/** Deleted definitions the audit log still holds, newest first, one per slug. */
const LoadDeletions = async (
  req: PayloadRequest,
  slug?: string,
): Promise<Deletion[]> => {
  const { docs } = await req.payload.find({
    collection: AUDIT_LOG_SLUG,
    depth: 0,
    limit: MAX_DELETIONS,
    overrideAccess: true,
    sort: "-createdAt",
    where: {
      collectionSlug: { equals: CUSTOM_ENTITIES_SLUG },
      action: { equals: "delete" },
      ...(slug ? { "details.definition.slug": { equals: slug } } : {}),
    },
  } as any);
  const bySlug = new Map<string, Deletion>();
  for (const entry of docs as any[]) {
    const definition = entry.details?.definition as StoredDeletion | undefined;
    const key = definition?.slug || definition?.jsonDefinition?.json?.slug;
    if (!key || !definition?.jsonDefinition?.json || bySlug.has(key)) {
      continue;
    }
    bySlug.set(key, {
      entryId: String(entry.id),
      slug: key,
      deletedAt: entry.createdAt,
      deletedBy: entry.actor?.label || null,
      definition,
    });
  }
  return Array.from(bySlug.values());
};

const ExistingSlugs = async (req: PayloadRequest): Promise<Set<string>> => {
  const { docs } = await req.payload.find({
    collection: CUSTOM_ENTITIES_SLUG,
    depth: 0,
    pagination: false,
    overrideAccess: true,
  } as any);
  return new Set((docs as any[]).map((d) => d.slug));
};

/**
 * GET /entities/deleted: definitions deleted and not created again since.
 * They stay restorable as long as the audit log keeps the entry
 * (AUDIT_LOG_RETENTION_DAYS).
 */
export const listDeletedEntities = async (
  req: PayloadRequest,
  res: Response,
) => {
  if (!RequireAdmin(req, res)) return;
  try {
    const [deletions, existing] = await Promise.all([
      LoadDeletions(req),
      ExistingSlugs(req),
    ]);
    res.status(200).json({
      docs: deletions
        .filter((d) => !existing.has(d.slug))
        .map(({ slug, deletedAt, deletedBy, definition }) => ({
          slug,
          name: definition.name || slug,
          extends: definition.jsonDefinition.json.extends?.collection ?? null,
          status: definition._status || "published",
          deletedAt,
          deletedBy,
          definition: definition.jsonDefinition.json,
        })),
    });
  } catch (error) {
    SendError(req, res, error);
  }
};

/**
 * POST /entities/:slug/restore: creates the definition again as it was when
 * it was last deleted, with the same checks as any other new definition.
 */
export const restoreEntity = async (req: PayloadRequest, res: Response) => {
  if (!RequireAdmin(req, res)) return;
  try {
    const slug = String(req.params.slug);
    const deletion = (await LoadDeletions(req, slug)).find(
      (d) => d.slug === slug,
    );
    if (!deletion) {
      Fail(
        res,
        404,
        "not_found",
        `The audit log has no deleted definition "${slug}"`,
      );
      return;
    }
    const { name, jsonDefinition, _status } = deletion.definition;
    const draft = _status === "draft";
    const doc = (await req.payload.create({
      collection: CUSTOM_ENTITIES_SLUG,
      data: {
        name: name || slug,
        slug,
        jsonDefinition,
        _status: draft ? "draft" : "published",
      },
      draft,
      ...LocalWrite(req, {
        [AUDIT_ACTION_CONTEXT]: "restore",
        [AUDIT_DETAILS_CONTEXT]: { deletedEntryId: deletion.entryId },
      }),
    } as any)) as any;
    Send(res, 201, doc);
  } catch (error) {
    SendError(req, res, error);
  }
};

type EntityDoc = {
  id: string;
  name?: string;
  slug?: string;
  _status?: "draft" | "published";
  jsonDefinition?: { kind?: string; json?: Record<string, any> };
  applyStatus?: string;
  restartRequired?: boolean;
  restart?: unknown;
  createdAt?: string;
  updatedAt?: string;
};

const JsonOf = (doc: EntityDoc | null) => doc?.jsonDefinition?.json;

/** Hash of the definition: instances report the one they serve. */
const RevisionOf = (doc: EntityDoc) => ToDefinitionVersion(doc)?.hash ?? null;

export const ToEntity = (doc: EntityDoc) => ({
  id: doc.id,
  slug: doc.slug,
  name: doc.name ?? doc.slug,
  extends: JsonOf(doc)?.extends?.collection ?? null,
  status: doc._status || "published",
  definition: JsonOf(doc) ?? null,
  revision: RevisionOf(doc),
  applyStatus: doc.applyStatus ?? "unknown",
  restartRequired: doc.restartRequired === true,
  createdAt: doc.createdAt,
  updatedAt: doc.updatedAt,
});

const Send = (res: Response, status: number, doc: EntityDoc) => {
  res.set("ETag", ETagOf(doc));
  res.status(status).json({
    ...ToEntity(doc),
    ...(doc.restart ? { restart: doc.restart } : {}),
  });
};

const Flag = (req: PayloadRequest, name: string) => {
  const value = StringParam((req.query as Record<string, unknown>)?.[name]);
  return value === "true" || value === "1";
};

type EntityInput = {
  slug: string;
  name: string;
  status: "draft" | "published";
  definition: Record<string, any>;
};

/** Read-only fields a client may send back unchanged (e.g. from a GET). */
const IGNORED = [
  "id",
  "extends",
  "revision",
  "applyStatus",
  "restartRequired",
  "restart",
  "createdAt",
  "updatedAt",
];
const WRITABLE = ["slug", "name", "status", "definition"];

const ParseBody = (
  req: PayloadRequest,
  res: Response,
  slug?: string,
): EntityInput | null => {
  const invalid = (message: string, path?: string): null => {
    Fail(res, 400, "invalid", message, path);
    return null;
  };
  const body = req.body as unknown as Record<string, any>;
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return invalid("The body must be a JSON object");
  }
  const unknown = Object.keys(body).filter(
    (k) => !WRITABLE.includes(k) && !IGNORED.includes(k),
  );
  if (unknown.length) {
    return invalid(`Unknown field(s): ${unknown.join(", ")}`, unknown[0]);
  }
  const { definition, name } = body;
  if (
    !definition ||
    typeof definition !== "object" ||
    Array.isArray(definition)
  ) {
    return invalid("definition must be a JSON object", "definition");
  }
  if (name !== undefined && (typeof name !== "string" || !name.trim())) {
    return invalid("name must be a non-empty string", "name");
  }
  const status = body.status ?? "published";
  if (status !== "draft" && status !== "published") {
    return invalid("status must be draft or published", "status");
  }
  const given = body.slug ?? slug ?? definition.slug ?? name;
  if (typeof given !== "string" || !given) {
    return invalid("slug is required", "slug");
  }
  // Only a slug made from the name is adapted; a given one must be valid.
  const own = body.slug || slug ? given : SlugUtils.Slugify(given);
  if (!own || !SlugUtils.IsValidSlug(own)) {
    return invalid(
      "slug can hold lowercase letters, digits, dashes and underscores",
      "slug",
    );
  }
  for (const [path, value] of [
    ["slug", body.slug],
    ["definition.slug", definition.slug],
  ]) {
    if (value !== undefined && value !== (slug ?? own)) {
      return invalid(
        slug
          ? `${path} differs from the URL. To rename an entity, create it with the new slug`
          : `${path} differs from slug`,
        path as string,
      );
    }
  }
  return { slug: own, name: name?.trim() || own, status, definition };
};

/**
 * The published version, or the draft when it was never published. Drafts of
 * a published definition aren't used by any instance.
 */
const FindBySlug = async (
  req: PayloadRequest,
  slug: string,
): Promise<EntityDoc | null> => {
  const { docs } = await req.payload.find({
    collection: CUSTOM_ENTITIES_SLUG,
    depth: 0,
    limit: 1,
    overrideAccess: false,
    user: req.user,
    where: { slug: { equals: slug } },
  } as any);
  return (docs[0] as unknown as EntityDoc) || null;
};

const ToData = (
  input: EntityInput,
  existing: EntityDoc | null,
): Record<string, any> => ({
  name: input.name,
  slug: input.slug,
  jsonDefinition: {
    // The backoffice editor's template choice stays as it was.
    ...(existing?.jsonDefinition ||
      (input.definition.extends
        ? {
            kind: "ExtensionEntity",
            extensionCollection: input.definition.extends.collection,
          }
        : { kind: "Custom" })),
    json: structuredClone(input.definition),
  },
  _status: input.status,
});

/** MongoDB model of a collection, for counts without access control. */
const ModelOf = (req: PayloadRequest, slug: string | undefined) =>
  slug
    ? ((req.payload.db as any)?.collections?.[slug] as
        { countDocuments: (filter: object) => Promise<number> } | undefined)
    : undefined;

/** Documents in a collection; null when no collection has the slug. */
const CountDocuments = async (
  req: PayloadRequest,
  slug: string | undefined,
  filter: object = {},
): Promise<number | null> => {
  const model = ModelOf(req, slug);
  return model ? model.countDocuments(filter) : null;
};

/** Documents that hold a value a destructive change would drop. */
const AffectedBy = (req: PayloadRequest, impact: FieldImpact) =>
  CountDocuments(
    req,
    impact.collection,
    impact.dataPath
      ? {
          [impact.dataPath]: impact.values
            ? { $in: impact.values }
            : { $exists: true, $ne: null },
        }
      : {},
  );

type PlannedChange = DefinitionChange & { affectedDocuments?: number | null };

export type EntityPlan = {
  operation: "create" | "update" | "delete" | "none";
  slug: string;
  /** What changes in the published definition. */
  changes: PlannedChange[];
  destructive: boolean;
  /** Documents in the collection today. */
  documents: number | null;
  restartRequired: boolean;
  /** Revision instances serve once the change is applied. */
  revision: string | null;
};

const SameEntity = (existing: EntityDoc, input: EntityInput) =>
  existing.name === input.name &&
  (existing._status || "published") === input.status;

/** What a write would do, without doing it. */
const Plan = async (
  req: PayloadRequest,
  existing: EntityDoc | null,
  input: EntityInput | null,
): Promise<EntityPlan> => {
  const slug = input?.slug ?? existing?.slug;
  const before = existing?._status === "draft" ? undefined : JsonOf(existing);
  // A draft changes nothing that is served.
  const isDraft = input?.status === "draft";
  const after = input ? input.definition : undefined;
  const target = (after ?? before)?.extends?.collection ?? slug;

  let changes: PlannedChange[] = [];
  if (input) {
    changes = await Promise.all(
      DefinitionImpacts(before ?? { slug }, after).map(async (impact) => ({
        ...PublicChange(impact),
        ...(impact.destructive
          ? { affectedDocuments: await AffectedBy(req, impact) }
          : {}),
      })),
    );
  }
  const documents = await CountDocuments(req, target);
  const removes = !input && Boolean(before) && !before.extends;
  const version = input
    ? ToDefinitionVersion({
        slug,
        jsonDefinition: { json: { ...after, slug } },
      })
    : null;
  const instances = await LoadAliveInstances(req.payload).catch(() => []);
  const served = instances.some(
    (i) => i.definitions?.[slug] && !i.definitions[slug].live,
  );
  return {
    operation: !input
      ? "delete"
      : !existing
        ? "create"
        : changes.length || !SameEntity(existing, input)
          ? "update"
          : "none",
    slug,
    changes,
    destructive: input
      ? !isDraft && changes.some((c) => c.destructive)
      : removes && documents !== 0,
    documents,
    restartRequired: isDraft
      ? false
      : input
        ? Boolean(version) &&
          StateOf(version, instances) !== "applied" &&
          (NeedsRestart(after as any) || served)
        : Boolean(before) && (NeedsRestart(before as any) || served),
    revision: version?.hash ?? null,
  };
};

const RefuseDestructive = (res: Response, plan: EntityPlan) => {
  const reasons = plan.changes
    .filter((c) => c.destructive)
    .map((c) => `${c.path} (${c.reason})`);
  res.status(409).json({
    errors: [
      {
        code: "destructive_change",
        message:
          plan.operation === "delete"
            ? `Deleting "${plan.slug}" takes ${plan.documents ?? "its"} document(s) off the APIs. Repeat the request with allowDestructive=true to confirm.`
            : `The change drops stored values or makes them invalid: ${reasons.join(", ")}. Repeat the request with allowDestructive=true to confirm.`,
      },
    ],
    plan,
  });
};

/** GET /entities: every definition, by slug. */
export const listEntities = async (req: PayloadRequest, res: Response) => {
  if (!RequireAdmin(req, res)) return;
  try {
    const limit = IntParam(req.query?.limit, 50, 1, 200);
    const page = IntParam(req.query?.page, 1, 1, 100_000);
    const status = StringParam(req.query?.status);
    if (status && status !== "draft" && status !== "published") {
      Fail(res, 400, "invalid", "status must be draft or published", "status");
      return;
    }
    const result = await req.payload.find({
      collection: CUSTOM_ENTITIES_SLUG,
      depth: 0,
      limit,
      page,
      sort: "slug",
      overrideAccess: false,
      user: req.user,
      where: status ? { _status: { equals: status } } : {},
    } as any);
    res.status(200).json({
      docs: (result.docs as unknown as EntityDoc[]).map(ToEntity),
      totalDocs: result.totalDocs,
      page,
      limit,
      hasNextPage: Boolean(result.hasNextPage),
    });
  } catch (error) {
    SendError(req, res, error);
  }
};

const NotFound = (res: Response) =>
  Fail(res, 404, "not_found", "Entity not found");

export const getEntity = async (req: PayloadRequest, res: Response) => {
  if (!RequireAdmin(req, res)) return;
  try {
    const doc = await FindBySlug(req, String(req.params.slug));
    if (!doc) {
      NotFound(res);
      return;
    }
    Send(res, 200, doc);
  } catch (error) {
    SendError(req, res, error);
  }
};

/**
 * GET /entities/:slug/status: whether every running instance serves the
 * current revision. Clients poll it after a write.
 */
export const getEntityStatus = async (req: PayloadRequest, res: Response) => {
  if (!RequireAdmin(req, res)) return;
  try {
    const slug = String(req.params.slug);
    const [doc, instances] = await Promise.all([
      FindBySlug(req, slug),
      LoadAliveInstances(req.payload),
    ]);
    const serving = instances.filter((i) => i.definitions?.[slug]);
    // A deleted definition is still "applied" somewhere until it's gone.
    if (!doc && !serving.length) {
      NotFound(res);
      return;
    }
    const version = doc ? ToDefinitionVersion(doc) : null;
    const applyStatus = !doc
      ? serving.some((i) => !i.definitions[slug].live)
        ? "pendingRestart"
        : "pending"
      : doc._status === "draft"
        ? "draft"
        : version
          ? StateOf(version, instances)
          : "unknown";
    res.status(200).json({
      slug,
      deleted: !doc,
      revision: version?.hash ?? null,
      applyStatus,
      converged: applyStatus === "applied",
      restartRequired: applyStatus === "pendingRestart",
      instances: instances.map((i) => ({
        id: i._id,
        revision: i.definitions?.[slug]?.hash ?? null,
        current: Boolean(
          version && i.definitions?.[slug]?.hash === version.hash,
        ),
      })),
    });
  } catch (error) {
    SendError(req, res, error);
  }
};

/** Creates or replaces a definition, or only says what would happen. */
const Write = async (
  req: PayloadRequest,
  res: Response,
  existing: EntityDoc | null,
  input: EntityInput,
) => {
  const data = ToData(input, existing);
  if (Flag(req, "dryRun")) {
    // The same checks as the save, on a copy.
    await ValidateDefinition(
      LocalWrite(req).req,
      ToData(input, existing) as any,
      existing || undefined,
    );
    res.status(200).json({
      dryRun: true,
      ...(await Plan(req, existing, input)),
    });
    return;
  }
  const plan = await Plan(req, existing, input);
  if (plan.destructive && !Flag(req, "allowDestructive")) {
    RefuseDestructive(res, plan);
    return;
  }
  const draft = input.status === "draft";
  // A draft of a published definition is stored as a version only: the
  // published one stays in use.
  const options = {
    collection: CUSTOM_ENTITIES_SLUG,
    data,
    draft,
    ...LocalWrite(req),
  };
  const doc = (await (existing
    ? req.payload.update({ ...options, id: existing.id } as any)
    : req.payload.create(options as any))) as unknown as EntityDoc;
  Send(res, existing ? 200 : 201, doc);
};

export const createEntity = async (req: PayloadRequest, res: Response) => {
  if (!RequireAdmin(req, res)) return;
  const input = ParseBody(req, res);
  if (!input) return;
  try {
    await Write(req, res, null, input);
  } catch (error) {
    SendError(req, res, error);
  }
};

/** PUT /entities/:slug: creates or replaces, so that it can be repeated. */
export const putEntity = async (req: PayloadRequest, res: Response) => {
  if (!RequireAdmin(req, res)) return;
  const input = ParseBody(req, res, String(req.params.slug));
  if (!input) return;
  try {
    const existing = await FindBySlug(req, input.slug);
    if (!CheckIfMatch(req, res, existing)) return;
    await Write(req, res, existing, input);
  } catch (error) {
    SendError(req, res, error);
  }
};

export const deleteEntity = async (req: PayloadRequest, res: Response) => {
  if (!RequireAdmin(req, res)) return;
  try {
    const existing = await FindBySlug(req, String(req.params.slug));
    if (!existing) {
      NotFound(res);
      return;
    }
    if (!CheckIfMatch(req, res, existing)) return;
    const plan = await Plan(req, existing, null);
    if (Flag(req, "dryRun")) {
      await RefuseIfReferenced(LocalWrite(req).req, existing);
      res.status(200).json({ dryRun: true, ...plan });
      return;
    }
    if (plan.destructive && !Flag(req, "allowDestructive")) {
      RefuseDestructive(res, plan);
      return;
    }
    const deleted = (await req.payload.delete({
      collection: CUSTOM_ENTITIES_SLUG,
      id: existing.id,
      ...LocalWrite(req),
    } as any)) as unknown as EntityDoc;
    res.status(200).json({
      slug: existing.slug,
      deleted: true,
      restartRequired: deleted?.restartRequired === true,
      ...(deleted?.restart ? { restart: deleted.restart } : {}),
    });
  } catch (error) {
    SendError(req, res, error);
  }
};

export const entitiesEndpoints: Endpoint[] = [
  { path: ENTITIES, method: "get", handler: listEntities },
  { path: ENTITIES, method: "post", handler: createEntity },
  // Before /:slug, which would match it.
  { path: `${ENTITIES}/deleted`, method: "get", handler: listDeletedEntities },
  { path: `${ENTITIES}/:slug`, method: "get", handler: getEntity },
  { path: `${ENTITIES}/:slug`, method: "put", handler: putEntity },
  { path: `${ENTITIES}/:slug`, method: "delete", handler: deleteEntity },
  { path: `${ENTITIES}/:slug/status`, method: "get", handler: getEntityStatus },
  { path: `${ENTITIES}/:slug/restore`, method: "post", handler: restoreEntity },
];
