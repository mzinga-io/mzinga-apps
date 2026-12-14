import type { CollectionConfig, FieldBase } from "mzinga/types";

/**
 * A collection opts in to the ingestion API through its `custom` config
 * (custom entities: the `custom` property of the JSON definition):
 *
 *   custom: { externalIdField: "erpCode", readModel: true }
 *
 * - `externalIdField`: a top-level, non-localized text, email or number field
 *   that identifies a record in the source system. Mzinga creates a unique
 *   index on it.
 * - `readModel`: the collection is a copy of data owned elsewhere. Only then
 *   can a bulk call skip events (`events: "none"`), because no v1 consumer
 *   relies on per-record events of a read model (decision EV1).
 */
export type IngestionSettings = {
  slug: string;
  externalIdField: string;
  readModel: boolean;
};

const ID_FIELD_TYPES = ["text", "email", "number"];

/** The settings, or an error message when the collection asks for ingestion but can't have it. */
export const GetIngestionSettings = (
  collection: Pick<CollectionConfig, "slug" | "fields" | "custom">,
): IngestionSettings | { error: string } | undefined => {
  const custom = (collection.custom || {}) as {
    externalIdField?: unknown;
    readModel?: unknown;
  };
  if (custom.externalIdField === undefined) {
    return undefined;
  }
  const name = custom.externalIdField;
  if (typeof name !== "string" || !name) {
    return { error: "custom.externalIdField must be a field name" };
  }
  const field = (collection.fields || []).find(
    (f) => (f as FieldBase).name === name,
  ) as (FieldBase & { type: string; hasMany?: boolean }) | undefined;
  if (!field) {
    return {
      error: `custom.externalIdField "${name}" isn't a top-level field`,
    };
  }
  if (!ID_FIELD_TYPES.includes(field.type) || field.hasMany) {
    return {
      error: `custom.externalIdField "${name}" must be a single text, email or number field`,
    };
  }
  if (field.localized) {
    return { error: `custom.externalIdField "${name}" can't be localized` };
  }
  return {
    slug: collection.slug,
    externalIdField: name,
    readModel: custom.readModel === true,
  };
};
