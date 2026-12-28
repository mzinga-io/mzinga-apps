import type { Field } from "mzinga/types";
import { FieldsIn } from "../utils/FieldsIn";

/**
 * Each language of a document is published on its own (K54): what the site
 * has, what stays a draft, and in which languages the document is there.
 * Pure: works on documents as they are in the database, with all languages.
 */
type Data = Record<string, any>;

export const PUBLISHED_LANGUAGES = "publishedLanguages";

/** What saving a published document does with its languages. */
export type PublishMode =
  /** Puts the language that is written on the site; the others stay as they are. */
  | "language"
  /** Publishes every language that has a title. */
  | "all"
  /** Takes the language off the site. */
  | "remove";

export const PUBLISH_MODES: PublishMode[] = ["language", "all", "remove"];

export type PublishedCollection = { fields: Field[]; titleField?: string };

const isObject = (value: unknown): value is Data =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);

const isSameRow = (a: Data, b: Data): boolean =>
  a?.id !== undefined &&
  String(a.id) === String(b?.id) &&
  a.blockType === b.blockType;

/**
 * `base` with the texts of `languages` as they are in `other`. A text that
 * `other` doesn't have is removed. Rows are found by their ID, so they can
 * be in another order.
 */
export const WithLanguages = (
  fields: Field[],
  base: Data,
  other: Data | undefined,
  languages: string[],
): Data => {
  const result: Data = { ...base };
  for (const field of FieldsIn(fields)) {
    const { name } = field;
    const value = base?.[name];
    const from = other?.[name];
    if (!name) {
      continue;
    }
    if (field.localized) {
      if (!isObject(value) && !isObject(from)) {
        continue;
      }
      // Kept when empty: a missing key would leave the old texts in MongoDB.
      const texts: Data = isObject(value) ? { ...value } : {};
      for (const language of languages) {
        const text = isObject(from) ? from[language] : undefined;
        if (text === undefined || text === null) {
          delete texts[language];
        } else {
          texts[language] = text;
        }
      }
      result[name] = texts;
    } else if (field.type === "group" && isObject(value)) {
      result[name] = WithLanguages(field.fields, value, from, languages);
    } else if (
      (field.type === "array" || field.type === "blocks") &&
      Array.isArray(value)
    ) {
      result[name] = value.map((row) => {
        const own =
          field.type === "blocks"
            ? field.blocks?.find((b: any) => b.slug === row?.blockType)?.fields
            : field.fields;
        return own && isObject(row)
          ? WithLanguages(
              own,
              row,
              Array.isArray(from)
                ? from.find((r) => isSameRow(row, r))
                : undefined,
              languages,
            )
          : row;
      });
    }
  }
  return result;
};

/** The same text for the same content, in any order of the keys. */
const stable = (value: unknown): string =>
  JSON.stringify(value, (_key, v) =>
    isObject(v)
      ? Object.fromEntries(
          Object.keys(v)
            .sort()
            .filter((key) => v[key] !== undefined && v[key] !== null)
            .map((key) => [key, v[key]]),
        )
      : v,
  );

const NOT_CONTENT = [
  "id",
  "_id",
  "__v",
  "createdAt",
  "updatedAt",
  "_status",
  PUBLISHED_LANGUAGES,
];
const contentOf = (doc: Data): Data => {
  const content = { ...doc };
  for (const key of NOT_CONTENT) {
    delete content[key];
  }
  return content;
};
const withoutLanguages = (
  { fields }: PublishedCollection,
  doc: Data,
  languages: string[],
) => WithLanguages(fields, doc, undefined, languages);

/** The languages with a title; all of them, when the title has no languages. */
export const LanguagesWithTitle = (
  { fields, titleField }: PublishedCollection,
  doc: Data | null | undefined,
  languages: string[],
): string[] => {
  const field = FieldsIn(fields).find((f) => f.name === titleField);
  if (!field?.localized) {
    return [...languages];
  }
  const titles = doc?.[titleField as string];
  return languages.filter((language) => {
    const title = isObject(titles) ? titles[language] : undefined;
    return typeof title === "string" ? title.trim() !== "" : title != null;
  });
};

/**
 * The languages that a document is on the site in. Documents from before 2.5
 * don't say: they are there in the languages with a title.
 */
export const LanguagesOnSite = (
  collection: PublishedCollection,
  published: Data | null | undefined,
  languages: string[],
): string[] => {
  if (published?._status !== "published") {
    return [];
  }
  const own = published[PUBLISHED_LANGUAGES];
  return Array.isArray(own)
    ? languages.filter((language) => own.includes(language))
    : LanguagesWithTitle(collection, published, languages);
};

export type Publication = {
  /** What the site gets. */
  published: Data;
  /** What isn't published yet: becomes the newest draft. */
  draft?: Data;
};

/**
 * Splits a change into what the site gets and what stays a draft.
 * `incoming` is the document with the change in it, `published` what the
 * site has now, and `newest` the draft that is waiting, if there is one: a
 * change of many documents starts from the published ones and doesn't know it.
 */
export const Publish = (
  collection: PublishedCollection,
  {
    incoming: change,
    newest,
    published,
    language,
    languages,
    mode = "language",
  }: {
    incoming: Data;
    newest?: Data;
    published: Data | null | undefined;
    /** The one that is written. Without it, e.g. for an old version that is restored, all are. */
    language?: string;
    languages: string[];
    mode?: PublishMode;
  },
): Publication => {
  const { fields } = collection;
  const others = languages.filter((l) => l !== language);
  const incoming =
    newest && language && languages.includes(language)
      ? WithLanguages(fields, change, newest, others)
      : change;
  const onSite = LanguagesOnSite(collection, published, languages);
  const as = (doc: Data, status: string, own: string[]): Data => ({
    ...doc,
    _status: status,
    [PUBLISHED_LANGUAGES]: languages.filter((l) => own.includes(l)),
  });

  if (mode === "remove") {
    const left = onSite.filter((l) => l !== language);
    if (!left.length || !published) {
      return { published: as(incoming, "draft", []) };
    }
    const site = withoutLanguages(
      collection,
      published,
      languages.filter((l) => !left.includes(l)),
    );
    for (const key of ["id", "_id", "__v", "createdAt", "updatedAt"]) {
      delete site[key];
    }
    return {
      published: as(site, "published", left),
      draft: as(incoming, "draft", left),
    };
  }
  if (incoming._status !== "published") {
    return { published: as(incoming, incoming._status ?? "draft", []) };
  }
  if (mode === "all" || !language || !languages.includes(language)) {
    const kept = !language && incoming[PUBLISHED_LANGUAGES];
    const own =
      Array.isArray(kept) && kept.length
        ? kept
        : LanguagesWithTitle(collection, incoming, languages);
    return { published: as(incoming, "published", own) };
  }

  const site = WithLanguages(
    fields,
    incoming,
    published && onSite.length
      ? withoutLanguages(
          collection,
          published,
          languages.filter((l) => !onSite.includes(l)),
        )
      : undefined,
    others,
  );
  const own = onSite
    .filter((l) => l !== language)
    .concat(
      LanguagesWithTitle(collection, site, languages).filter(
        (l) => l === language,
      ),
    );
  const all = WithLanguages(fields, site, incoming, others);
  return {
    published: as(site, "published", own),
    ...(stable(contentOf(all)) === stable(contentOf(site))
      ? {}
      : { draft: as(all, "draft", own) }),
  };
};

export type LanguageState = "published" | "changed" | "draft" | "empty";

/** For the backoffice: what the site has, and what is still to publish. */
export const StateOfLanguages = (
  collection: PublishedCollection,
  newest: Data,
  published: Data | null | undefined,
  languages: string[],
): { languages: Record<string, LanguageState>; sharedChanges: boolean } => {
  const { fields } = collection;
  const onSite = LanguagesOnSite(collection, published, languages);
  const written = LanguagesWithTitle(collection, newest, languages);
  const only = (doc: Data, own: string[]) =>
    stable(
      contentOf(
        withoutLanguages(
          collection,
          doc,
          languages.filter((l) => !own.includes(l)),
        ),
      ),
    );
  const stateOf = (language: string): LanguageState => {
    if (!onSite.includes(language)) {
      return written.includes(language) ? "draft" : "empty";
    }
    // Texts only: the rows of the published document, with the newest texts.
    const changed = WithLanguages(fields, published as Data, newest, [
      language,
    ]);
    return only(changed, [language]) === only(published as Data, [language])
      ? "published"
      : "changed";
  };
  return {
    languages: Object.fromEntries(languages.map((l) => [l, stateOf(l)])),
    sharedChanges:
      onSite.length > 0 && only(newest, []) !== only(published as Data, []),
  };
};
