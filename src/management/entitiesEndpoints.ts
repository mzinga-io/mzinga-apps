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
  Fail,
  MANAGEMENT_PREFIX,
  RequireAdmin,
  SendError,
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
    res.status(201).json({
      id: doc.id,
      slug,
      name: doc.name,
      status: doc._status,
      applyStatus: doc.applyStatus,
      restartRequired: doc.restartRequired === true,
      ...(doc.restart ? { restart: doc.restart } : {}),
    });
  } catch (error) {
    SendError(req, res, error);
  }
};

export const entitiesEndpoints: Endpoint[] = [
  {
    path: `${ENTITIES}/deleted`,
    method: "get",
    handler: listDeletedEntities,
  },
  {
    path: `${ENTITIES}/:slug/restore`,
    method: "post",
    handler: restoreEntity,
  },
];
