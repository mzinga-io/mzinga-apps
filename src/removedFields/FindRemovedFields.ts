import type { Payload } from "mzinga";
import { MZingaLogger } from "../utils/MZingaLogger";
import {
  AreRemovedFieldsReturned,
  NameRemovedField,
  WithoutRemovedFields,
} from "./RemovedFields";

export type RemovedField = {
  collection: string;
  /** Without positions in lists, for example `address.city`. */
  path: string;
  /** Records that have a value for it. */
  records: number;
};

/** What the startup looks at in each collection: enough to name the fields. */
const SAMPLE = 50;

/** Empty in every way that a site could notice. */
const isEmpty = (value: unknown) =>
  value === null ||
  value === undefined ||
  value === "" ||
  (Array.isArray(value) && !value.length);

/**
 * The values in the database that no field describes, by collection. Reads the
 * database directly and changes nothing. With `newest`, only that many of the
 * newest records of each collection.
 */
export const FindRemovedFields = async (
  payload: Payload,
  { newest }: { newest?: number } = {},
): Promise<RemovedField[]> => {
  const locales =
    (payload.config.localization && payload.config.localization.localeCodes) ||
    [];
  const found: RemovedField[] = [];
  for (const [slug, { config }] of Object.entries(payload.collections)) {
    const collection = (payload.db as any).collections?.[slug]?.collection;
    if (!collection) {
      continue;
    }
    const records = new Map<string, number>();
    const cursor = collection.find({});
    if (newest) {
      cursor.sort({ _id: -1 }).limit(newest);
    }
    for await (const doc of cursor) {
      const paths = new Set<string>();
      const filled = Object.fromEntries(
        Object.entries(doc).filter(([, value]) => !isEmpty(value)),
      );
      WithoutRemovedFields(filled, config.fields, {
        locales,
        onRemoved: (path) => paths.add(path),
      });
      paths.forEach((path) => records.set(path, (records.get(path) || 0) + 1));
    }
    for (const [path, count] of [...records].sort(([a], [b]) =>
      a.localeCompare(b),
    )) {
      found.push({ collection: slug, path, records: count });
    }
  }
  return found;
};

/** Names them in the log, from the newest records. The script finds them all. */
export const NameRemovedFieldsAtStartup = async (
  payload: Payload,
): Promise<void> => {
  if (AreRemovedFieldsReturned()) {
    return;
  }
  try {
    for (const { collection, path } of await FindRemovedFields(payload, {
      newest: SAMPLE,
    })) {
      NameRemovedField(collection, path);
    }
  } catch (error) {
    MZingaLogger.Instance?.warn(
      `[ENTITIES] Could not look for removed fields: ${(error as Error)?.message}`,
    );
  }
};
