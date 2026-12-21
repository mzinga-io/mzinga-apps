import type { Field } from "mzinga/types";
import CollectionSelectField from "../components/fields/CollectionSelectField";

type ValidateArgs = {
  payload?: { collections?: Record<string, unknown> };
};

/**
 * A collection slug is valid when the collection exists now: built-in, plugin
 * or custom entity, including the custom entities registered while the
 * instance runs. In the browser there is no `payload`: the server checks.
 */
export const ValidateCollectionSlug =
  (exclude: string[] = []) =>
  (value: unknown, args?: ValidateArgs): string | true => {
    if (typeof value !== "string" || !value) {
      return "This field is required.";
    }
    if (exclude.includes(value)) {
      return `"${value}" can't be chosen here.`;
    }
    const collections = args?.payload?.collections;
    if (collections && !collections[value]) {
      return `"${value}" is not a collection.`;
    }
    return true;
  };

/**
 * A required `collectionSlug` field that accepts any collection of the
 * running instance. Stored as text, not as a select: a select's options (and
 * the database schema built from them) are fixed when the instance starts,
 * so custom entities created later were rejected. The admin UI still shows a
 * list of the collections it knows.
 */
export const CollectionSlugField = (options: {
  label?: string;
  description?: string;
  exclude?: string[];
}): Field => ({
  // Not "collection": Mongoose reserves that name on documents.
  name: "collectionSlug",
  label: options.label || "Collection",
  type: "text",
  required: true,
  index: true,
  validate: ValidateCollectionSlug(options.exclude) as any,
  custom: { exclude: options.exclude || [] },
  admin: {
    description: options.description,
    components: { Field: CollectionSelectField },
  },
});
