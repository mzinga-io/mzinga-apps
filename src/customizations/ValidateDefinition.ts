import collectionSchema from "mzinga/dist/collections/config/schema";
import { APIError } from "mzinga/errors";
import type { PayloadRequest } from "mzinga/types";
import { ConfigUtils } from "../utils/ConfigUtils";
import { CollectionCatalog } from "../utils/CollectionCatalog";
import { RolesRegistry } from "../utils/RolesRegistry";
import { SlugUtils } from "../utils/SlugUtils";
import { CUSTOM_ENTITIES_SLUG } from "./CustomEntitiesConstants";
import { DefinitionReferences } from "./LiveCustomEntities";

type DefinitionData = {
  name?: string;
  slug?: string;
  jsonDefinition?: { json?: Record<string, any>; [key: string]: unknown };
};

/**
 * Two definitions with the same slug would replace each other: only one is
 * served, and which one depends on the order they're read in. Definitions
 * that already share a slug can still be edited, so that they can be renamed.
 */
const RefuseDuplicate = async (
  req: PayloadRequest,
  slug: string,
  original: { id?: string | number; slug?: string } | undefined,
) => {
  if (original?.slug === slug) {
    return;
  }
  const { docs } = await req.payload.find({
    collection: CUSTOM_ENTITIES_SLUG,
    depth: 0,
    limit: 1,
    overrideAccess: true,
    req,
    where: {
      and: [
        { slug: { equals: slug } },
        ...(original?.id ? [{ id: { not_equals: original.id } }] : []),
      ],
    },
  });
  if (docs.length) {
    const name = (docs[0] as { name?: string }).name;
    throw new APIError(
      `The slug "${slug}" is already used by the custom entity "${name || slug}". Edit that one, or choose another name or slug.`,
      409,
      undefined,
      true,
    );
  }
};

/**
 * Checks a definition before it is saved (also without saving it, for the
 * management API's dry run) and writes the slug into it.
 */
export const ValidateDefinition = async <T extends DefinitionData>(
  req: PayloadRequest,
  data: T,
  original?: { id?: string | number; slug?: string },
): Promise<T> => {
  const { payload } = req;
  const json = data?.jsonDefinition?.json;
  if (!json || typeof json !== "object" || Array.isArray(json)) {
    throw new APIError(
      'The definition is missing: send it as "jsonDefinition": { "json": { "fields": [...] } }.',
      400,
    );
  }
  const slug = data.slug || SlugUtils.Slugify(data.name);
  json.slug = slug;
  if (
    !json.extends &&
    (CollectionCatalog.IsBuiltIn(slug) ||
      (payload.collections?.[slug] && !CollectionCatalog.IsCustomEntity(slug)))
  ) {
    throw new APIError(
      `The slug "${slug}" is used by a built-in or plugin collection. Choose another name or slug.`,
      400,
    );
  }
  await RefuseDuplicate(req, slug, original);
  // Pick up roles created on other pods since the last refresh.
  await RolesRegistry.Refresh(payload);
  const utils = new ConfigUtils(payload.config.collections);
  const unknownRoles = utils.GetUnknownRoles(json as any);
  if (unknownRoles.length) {
    throw new APIError(
      `Unknown role(s) in accessByRoles: ${unknownRoles.join(", ")}. ` +
        `Use a built-in role or create the role in Admin > Roles first.`,
      400,
    );
  }
  // An extension changes the collection it extends: here, only copies.
  const collections = (payload.config.collections || []).map((c) => ({ ...c }));
  const transformed = utils.TransformCollection(
    { ...payload.config, collections } as typeof payload.config,
    JSON.parse(JSON.stringify(json)),
  );
  const { warning } = await collectionSchema.validateAsync(transformed, {
    abortEarly: false,
    allowUnknown: false,
    stripUnknown: false,
    warnings: true,
  });
  if (warning) {
    throw new APIError(warning.message, 400);
  }
  return data;
};

/**
 * A collection can't be removed while others point to it: the definition
 * would be gone but the collection would stay until a restart.
 */
export const RefuseIfReferenced = async (
  req: PayloadRequest,
  doc: any,
): Promise<void> => {
  const json = doc?.jsonDefinition?.json;
  const slug = json?.slug || doc?.slug;
  if (!slug || json?.extends) {
    return;
  }
  const others = await req.payload.find({
    collection: CUSTOM_ENTITIES_SLUG,
    depth: 0,
    pagination: false,
    overrideAccess: true,
    where: { id: { not_equals: doc.id } },
    req,
  });
  const referencedBy = others.docs
    .map((other: any) => other?.jsonDefinition?.json)
    .filter((other) => other && DefinitionReferences(other).has(slug))
    .map((other) => other.slug || "(extension)");
  if (referencedBy.length) {
    throw new APIError(
      `"${slug}" is referenced by ${referencedBy.join(", ")}: remove those relationships first.`,
      400,
    );
  }
};
