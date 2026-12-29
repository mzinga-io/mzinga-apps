import type { Payload } from "mzinga";

/**
 * Mzinga 2.5: `body` of a story is one list of blocks for all languages, and
 * only the texts in it have languages. Before, each language had a list of its
 * own: `{ en: [...], it: [...] }`. This puts those lists together.
 */
type Row = Record<string, any>;
type ByLanguage = Record<string, Row[]>;

/** The stories as they were, to go back to an earlier version. */
export const STORIES_BACKUP_COLLECTION = "stories-before-2-5";

export const IsByLanguage = (body: unknown): body is ByLanguage =>
  Boolean(body) &&
  typeof body === "object" &&
  !Array.isArray(body) &&
  Object.values(body as object).every((v) => v === null || Array.isArray(v));

const columnsOf = (blocks: Row[]): Row[] =>
  blocks
    .filter((b) => b?.blockType === "content")
    .flatMap((b) => (Array.isArray(b.columns) ? b.columns : []));
const formsOf = (blocks: Row[]): Row[] =>
  blocks.filter((b) => b?.blockType === "embeddedForm");

/** What isn't text, in order: the same for all languages from now on. */
const outline = (blocks: Row[]): string =>
  JSON.stringify(
    blocks.map((b) => [
      b.blockType,
      ...["media", "video", "mediaGallery", "form", "oEmbedURL"].map((name) =>
        String(b[name] ?? ""),
      ),
      (Array.isArray(b.columns) ? b.columns : []).map((c: Row) => [
        c.width,
        c.alignment,
      ]),
    ]),
  );

const htmlOf = (column?: Row): string => column?.serialized?.html || "";

/**
 * The first language that has blocks, the default one if it can, gives the
 * layout. The texts of the others go into it in their order, and none is lost:
 * the ones that are too many go to the end.
 */
export const JoinBodies = (
  body: ByLanguage,
  defaultLanguage: string,
): { blocks: Row[]; sameLayout: boolean } => {
  const languages = Object.keys(body)
    .filter((language) => body[language]?.length)
    .sort(
      (a, b) =>
        Number(b === defaultLanguage) - Number(a === defaultLanguage) ||
        a.localeCompare(b),
    );
  if (!languages.length) {
    return { blocks: [], sameLayout: true };
  }
  const [first, ...others] = languages;
  const blocks = body[first].map((block) =>
    block?.blockType === "content"
      ? {
          ...block,
          columns: (Array.isArray(block.columns) ? block.columns : []).map(
            (column: Row) => ({
              ...column,
              richText: { [first]: column.richText ?? [] },
              serialized: { html: { [first]: htmlOf(column) } },
            }),
          ),
        }
      : block?.blockType === "embeddedForm"
        ? { ...block, richText: { [first]: block.richText ?? [] } }
        : { ...block },
  );
  for (const language of others) {
    const own = body[language];
    let columns = columnsOf(blocks);
    const texts = columnsOf(own);
    if (!columns.length && texts.length) {
      // Only this language has texts.
      const added = {
        ...own.find((b) => b?.blockType === "content"),
        columns: [
          {
            ...texts[0],
            richText: {},
            serialized: { html: {} },
          },
        ],
      };
      blocks.push(added);
      columns = columnsOf(blocks);
    }
    columns.forEach((column, index) => {
      const mine =
        index === columns.length - 1 ? texts.slice(index) : [texts[index]];
      // Empty, not missing: a missing text shows the default language.
      column.richText[language] = mine.flatMap((c) => c?.richText || []);
      column.serialized.html[language] = mine.map(htmlOf).join("");
    });
    const forms = formsOf(own);
    formsOf(blocks).forEach((form, index) => {
      form.richText[language] = forms[index]?.richText ?? [];
    });
  }
  return {
    blocks,
    sameLayout: others.every(
      (language) => outline(body[language]) === outline(body[first]),
    ),
  };
};

type RawCollection = {
  find: (filter: object) => AsyncIterable<Row>;
  updateOne: (
    filter: object,
    change: object,
    options?: object,
  ) => Promise<unknown>;
};

/** Safe to repeat: a story that has the new form is left alone. */
export const MigrateStoryBodies = async (
  payload: Payload,
  collection: (name: string) => RawCollection = (name) =>
    (payload.db as any).connection.db.collection(name),
): Promise<string> => {
  if (!payload.collections.stories) {
    return "no stories collection";
  }
  const { localization } = payload.config;
  const defaultLanguage = localization ? localization.defaultLocale : "en";
  const stories = (payload.db as any).collections.stories.collection.name;
  const versions = (payload.db as any).versions.stories?.collection.name;
  const backup = collection(STORIES_BACKUP_COLLECTION);
  let changed = 0;
  const layouts: string[] = [];
  for (const [name, path] of [
    [stories, "body"],
    ...(versions ? [[versions, "version.body"]] : []),
  ]) {
    const source = collection(name);
    for await (const doc of source.find({
      [path]: { $type: "object" },
      // Of an array, $type looks at its items.
      [`${path}.0`]: { $exists: false },
    })) {
      const body = path === "body" ? doc.body : doc.version?.body;
      if (!IsByLanguage(body)) {
        continue;
      }
      const { blocks, sameLayout } = JoinBodies(body, defaultLanguage);
      await backup.updateOne(
        { _id: `${name}:${doc._id}` },
        { $setOnInsert: { collection: name, document: doc._id, body } },
        { upsert: true },
      );
      // Not if somebody saved it in the meantime.
      await source.updateOne(
        { _id: doc._id, [path]: body },
        { $set: { [path]: blocks } },
      );
      changed++;
      if (!sameLayout && name === stories) {
        layouts.push(String(doc._id));
      }
    }
  }
  return `${changed} stories and versions changed to one list of blocks; the bodies as they were are in "${STORIES_BACKUP_COLLECTION}"${
    layouts.length
      ? `. The languages had a different layout, images or forms, and now have the ones of the first language: check the stories ${layouts.join(", ")}`
      : ""
  }`;
};
