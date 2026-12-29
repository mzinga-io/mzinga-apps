import type { Payload } from "mzinga";

/**
 * Which source text was translated, and what was written, as fingerprints. So
 * a text that didn't change isn't translated again, and one that a person
 * corrected is known (K49). A plain MongoDB collection, like the idempotency
 * keys: no API and no screen.
 */
export const TRANSLATIONS_COLLECTION = "mzinga_translations";
/** A person can throw away a draft, and an earlier translation is back. */
const KEPT = 5;

export type Remembered = {
  path: string;
  source: string;
  /** The newest first. */
  written: string[];
};

type Entry = { _id: string; fields: Remembered[]; updatedAt: Date };
type Collection = {
  findOne(filter: object): Promise<Entry | null>;
  updateOne(filter: object, change: object, options: object): Promise<unknown>;
};

const collectionOf = (payload: Payload): Collection =>
  (payload.db as any).connection.db.collection(TRANSLATIONS_COLLECTION);

const keyOf = (slug: string, id: string | number, language: string) =>
  `${slug}/${id}/${language}`;

export const ReadMemory = async (
  payload: Payload,
  slug: string,
  id: string | number,
  language: string,
): Promise<Remembered[]> =>
  (await collectionOf(payload).findOne({ _id: keyOf(slug, id, language) }))
    ?.fields || [];

/** `known`: all fields the document has now; the others are forgotten. */
export const WriteMemory = async (
  payload: Payload,
  slug: string,
  id: string | number,
  language: string,
  before: Remembered[],
  written: { path: string; source: string; target: string }[],
  known: string[],
): Promise<void> => {
  const fields = new Map(
    before.filter((f) => known.includes(f.path)).map((f) => [f.path, f]),
  );
  for (const { path, source, target } of written) {
    const earlier = fields.get(path)?.written || [];
    fields.set(path, {
      path,
      source,
      written: [target, ...earlier.filter((t) => t !== target)].slice(0, KEPT),
    });
  }
  await collectionOf(payload).updateOne(
    { _id: keyOf(slug, id, language) },
    { $set: { fields: [...fields.values()], updatedAt: new Date() } },
    { upsert: true },
  );
};
