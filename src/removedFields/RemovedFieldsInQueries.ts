import { QueryError } from "mzinga/errors";
import type { Field } from "mzinga/types";
import { MZingaLogger } from "../utils/MZingaLogger";
import { AreRemovedFieldsReturned, ShapeOf } from "./RemovedFields";

/**
 * A value that isn't in the answers must not be found out by asking either.
 * Core refuses a filter on a field that doesn't exist, except inside blocks,
 * and sorts by any name. So both are looked at where every query passes: the
 * database adapter.
 */
type Json = Record<string, any>;
type Adapter = (args: any) => any;

const OWN = ["id", "_id", "_status", "createdAt", "updatedAt"];
const OF_VERSIONS = [...OWN, "autosave", "latest", "parent", "version"];
const OF_BLOCKS = ["id", "_id", "blockName", "blockType"];
const isPosition = (segment: string) => /^\d+$/.test(segment);

type Unknown = { insideBlocks: boolean };

/** Where a path leaves the fields that exist; nothing when it doesn't. */
export const UnknownInPath = (
  path: string,
  fields: Field[],
  options: { locales?: string[]; fieldsOf?: (slug: string) => Field[] } = {},
): Unknown | undefined => {
  const segments = path.split(".");
  let level: Field[][] = [fields];
  let own: string[] = OWN;
  let insideBlocks = false;
  while (segments.length) {
    const segment = segments.shift();
    if (own !== OWN && isPosition(segment)) {
      continue;
    }
    const field: Json | undefined = level
      .map((list) => ShapeOf(list).get(segment))
      .find(Boolean);
    if (!field) {
      return own.includes(segment) ? undefined : { insideBlocks };
    }
    if (field.localized && options.locales?.includes(segments[0])) {
      segments.shift();
    }
    if (field.type === "blocks") {
      insideBlocks = true;
      own = OF_BLOCKS;
      level = field.blocks.map((block: Json) => block.fields);
    } else if (["array", "group", "tab"].includes(field.type)) {
      own = ["id", "_id"];
      level = [field.fields];
    } else if (
      ["relationship", "upload"].includes(field.type) &&
      typeof field.relationTo === "string" &&
      segments.length
    ) {
      const related = options.fieldsOf?.(field.relationTo);
      if (!related) {
        return undefined;
      }
      own = OWN;
      level = [related];
    } else {
      // Text, JSON, rich text: what follows is inside the value.
      return undefined;
    }
  }
  return undefined;
};

const pathsIn = (where: any): string[] =>
  Object.entries(where || {}).flatMap(([key, value]) =>
    ["and", "or"].includes(key.toLowerCase()) && Array.isArray(value)
      ? value.flatMap(pathsIn)
      : [key],
  );

export const WithoutRemovedFieldsInQueries =
  (create: Adapter): Adapter =>
  (args) => {
    const db = create(args);
    const fieldsOf = (slug: string): Field[] | undefined =>
      db.payload?.collections?.[slug]?.config?.fields;

    const checked = (query: Json, versions: boolean): Json => {
      const fields = fieldsOf(query.collection);
      if (!fields || AreRemovedFieldsReturned()) {
        return query;
      }
      const options = {
        fieldsOf,
        locales: db.payload.config?.localization?.localeCodes,
      };
      const unknownIn = (path: string) => {
        if (versions && OF_VERSIONS.includes(path)) {
          return undefined;
        }
        return UnknownInPath(
          versions ? path.replace(/^version\./, "") : path,
          fields,
          options,
        );
      };
      const refused = pathsIn(query.where)
        // GraphQL writes `a__b` for `a.b`.
        .map((path) => path.replace(/(?!^)__/g, "."))
        .filter((path) => unknownIn(path)?.insideBlocks);
      if (refused.length) {
        throw new QueryError(refused.map((path) => ({ path })));
      }
      if (typeof query.sort === "string" && query.sort) {
        const by = query.sort.replace(/^-/, "").replace(/(?!^)__/g, ".");
        if (unknownIn(by)) {
          MZingaLogger.Instance?.debug(
            `[ENTITIES] "${query.collection}" isn't sorted by "${by}": it isn't a field.`,
          );
          // The usual order, as without `sort`.
          return { ...query, sort: undefined };
        }
      }
      return query;
    };

    for (const [name, versions] of [
      ["find", false],
      ["count", false],
      ["queryDrafts", true],
      ["findVersions", true],
    ] as const) {
      const original = db[name];
      if (typeof original === "function") {
        db[name] = async (query: Json) =>
          original.call(db, checked(query, versions));
      }
    }
    return db;
  };
