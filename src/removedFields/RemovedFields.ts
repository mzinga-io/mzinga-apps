import type { Field } from "mzinga/types";
import { MZingaLogger } from "../utils/MZingaLogger";

/**
 * Values in the database that no field describes any more (V27-1): the field
 * of a custom entity was removed or renamed, or an extension hides it. The API
 * leaves them out; nothing is deleted, and they come back with the field.
 *
 * No server-only import here: the browser's bundle has this file too.
 */

/** `true` returns these values as up to 2.6. */
export const RETURN_REMOVED_FIELDS_ENV =
  "CUSTOM_ENTITIES_RETURN_REMOVED_FIELDS";

export const AreRemovedFieldsReturned = (
  env: Record<string, string | undefined> = process.env,
): boolean =>
  ["true", "1"].includes(
    (env?.[RETURN_REMOVED_FIELDS_ENV] || "").trim().toLowerCase(),
  );

type Json = Record<string, any>;
type AnyField = Json;

/** Names Mzinga itself puts next to the fields of a record. */
const OWN_NAMES = new Set([
  "id",
  "_id",
  "__v",
  "_status",
  "_strategy",
  "collection",
  "createdAt",
  "updatedAt",
]);
const ROW_NAMES = new Set(["id", "_id"]);
const BLOCK_NAMES = new Set(["id", "_id", "blockName", "blockType"]);

const shapes = new WeakMap<object, Map<string, AnyField>>();

/** The fields by name at one level: rows and tabs without a name have none. */
export const ShapeOf = (fields: Field[] = []): Map<string, AnyField> => {
  const known = shapes.get(fields);
  if (known) {
    return known;
  }
  const shape = new Map<string, AnyField>();
  for (const field of fields as AnyField[]) {
    if (field.type === "tabs") {
      for (const tab of field.tabs || []) {
        if (tab.name) {
          shape.set(tab.name, { ...tab, type: "tab" });
        } else {
          ShapeOf(tab.fields).forEach((f, name) => shape.set(name, f));
        }
      }
    } else if (field.name) {
      if (field.type !== "ui") {
        shape.set(field.name, field);
      }
    } else if (Array.isArray(field.fields)) {
      ShapeOf(field.fields).forEach((f, name) => shape.set(name, f));
    }
  }
  shapes.set(fields, shape);
  return shape;
};

const isObject = (value: unknown): value is Json =>
  Boolean(value) &&
  typeof value === "object" &&
  !Array.isArray(value) &&
  // Not a date or an ID of the database.
  ["Object", undefined].includes((value as Json).constructor?.name);

type Options = {
  /** Languages: a record with all of them has one value for each. */
  locales?: string[];
  /** Called with the path of each value that is left out, without positions. */
  onRemoved?: (path: string) => void;
};

const inFields = (
  value: Json,
  fields: Field[],
  own: Set<string>,
  path: string,
  options: Options,
): Json => {
  const shape = ShapeOf(fields);
  const result: Json = {};
  for (const [name, item] of Object.entries(value)) {
    const field = shape.get(name);
    if (field) {
      result[name] = inField(item, field, `${path}${name}`, options);
    } else if (own.has(name)) {
      result[name] = item;
    } else if (item !== undefined) {
      options.onRemoved?.(`${path}${name}`);
    }
  }
  return result;
};

const inField = (
  value: any,
  field: AnyField,
  path: string,
  options: Options,
): any => {
  const group = field.type === "group" || field.type === "tab";
  const list = field.type === "array" || field.type === "blocks";
  if ((!group && !list) || !value || typeof value !== "object") {
    return value;
  }
  if (isObject(value)) {
    const keys = Object.keys(value);
    const byLanguage =
      field.localized &&
      keys.length > 0 &&
      keys.every((key) => options.locales?.includes(key));
    if (byLanguage) {
      return Object.fromEntries(
        keys.map((key) => [
          key,
          inField(value[key], { ...field, localized: false }, path, options),
        ]),
      );
    }
    return group
      ? inFields(value, field.fields, new Set(), `${path}.`, options)
      : value;
  }
  if (!list || !Array.isArray(value)) {
    return value;
  }
  if (field.type === "array") {
    return value.map((row) =>
      isObject(row)
        ? inFields(row, field.fields, ROW_NAMES, `${path}.`, options)
        : row,
    );
  }
  return value.flatMap((row) => {
    if (!isObject(row)) {
      return [row];
    }
    const block = field.blocks.find((b: Json) => b.slug === row.blockType);
    if (!block) {
      options.onRemoved?.(`${path} (block "${row.blockType}")`);
      return [];
    }
    return [inFields(row, block.fields, BLOCK_NAMES, `${path}.`, options)];
  });
};

/** A copy of the record with only what its fields describe. */
export const WithoutRemovedFields = <T>(
  doc: T,
  fields: Field[],
  options: Options = {},
): T =>
  isObject(doc) ? (inFields(doc, fields, OWN_NAMES, "", options) as T) : doc;

type HookLike = {
  collection?: { fields?: Field[]; slug?: string } | null;
  req?: any;
};

const localesOf = (req: any): string[] =>
  req?.payload?.config?.localization?.localeCodes || [];

const named = new Set<string>();

/** Says once for each field that it is left out. */
export const NameRemovedField = (slug: string, path: string): void => {
  const key = `${slug}.${path}`;
  if (named.has(key)) {
    return;
  }
  named.add(key);
  MZingaLogger.Instance?.info(
    `[ENTITIES] "${slug}": the database has values for "${path}", which isn't a field any more or is hidden. The API leaves them out (${RETURN_REMOVED_FIELDS_ENV}=true returns them).`,
  );
};

/**
 * For hooks that pass on, or compare, the record as it was before a change:
 * core gives them every value in the database.
 */
export const ForOthers = <T>(doc: T, args: HookLike): T =>
  AreRemovedFieldsReturned() || !args.collection?.fields
    ? doc
    : WithoutRemovedFields(doc, args.collection.fields, {
        locales: localesOf(args.req),
      });

const MARK = Symbol.for("mzinga.removed-fields");

const afterRead = Object.assign(
  ({ collection, doc, req }: any) =>
    AreRemovedFieldsReturned()
      ? doc
      : WithoutRemovedFields(doc, collection.fields, {
          locales: localesOf(req),
          onRemoved: (path) => NameRemovedField(collection.slug, path),
        }),
  { [MARK]: true },
);

/**
 * The first hook after a record is read, in every collection: REST, GraphQL,
 * MCP, exports, real-time messages, versions and related records all pass
 * here. First, so that what other hooks add stays.
 */
export const LeaveOutRemovedFields = <T extends { hooks?: any }>(
  collections: T[],
): T[] => {
  for (const collection of collections) {
    const hooks = (collection.hooks = collection.hooks || {});
    const list: any[] = hooks.afterRead || [];
    if (!list.some((hook) => hook?.[MARK])) {
      hooks.afterRead = [afterRead, ...list];
    }
  }
  return collections;
};
