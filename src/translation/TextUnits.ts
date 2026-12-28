import { createHash } from "crypto";
import type { Field } from "mzinga/types";
import {
  Element,
  Escape,
  FromMarkedText,
  HasWords,
  IsLeaf,
  Node,
  ToMarkedText,
  Unescape,
} from "./MarkedText";

/**
 * The texts of a document that have languages, found with the definition of
 * its collection. Pure: no database.
 */
type Data = Record<string, any>;

/** One value that has languages, such as `title` or the text of a column. */
export type Unit = {
  /** With the IDs of the rows: the same for as long as the row is there. */
  path: string;
  /** Without them: what a person calls the field. */
  name: string;
  field: Field;
  source: unknown;
  target: unknown;
  /** Where it is in the document. */
  at: (string | number)[];
};

const TEXTS = ["text", "textarea", "richText"];
const CONTAINERS = ["group", "array", "blocks"];

const isHidden = (field: any): boolean =>
  Boolean(field.hidden || field.admin?.hidden || field.admin?.disabled);
/** Rows, collapsibles and tabs without a name: their fields are next to the others. */
const isLayout = (field: any): boolean =>
  !field.name && Array.isArray(field.fields);

const fieldsIn = (fields: Field[] = []): any[] =>
  fields.flatMap((field: any) =>
    field.type === "tabs"
      ? (field.tabs || []).flatMap((tab: any) =>
          tab.name ? [{ ...tab, type: "group" }] : fieldsIn(tab.fields),
        )
      : isLayout(field)
        ? fieldsIn(field.fields)
        : [field],
  );

const fieldsOfRow = (field: any, row: Data): Field[] | undefined =>
  field.type === "blocks"
    ? field.blocks?.find((b: any) => b.slug === row?.blockType)?.fields
    : field.fields;

/** Does it hold a text, at any depth? */
const holdsText = (field: any): boolean =>
  !isHidden(field) &&
  (TEXTS.includes(field.type) ||
    (CONTAINERS.includes(field.type) &&
      (field.type === "blocks"
        ? (field.blocks || []).flatMap((b: any) => fieldsIn(b.fields))
        : fieldsIn(field.fields)
      ).some(holdsText)));

/** The names a user can choose from, e.g. `title`, `body.columns.richText`. */
export const TranslatableNames = (fields: Field[], prefix = ""): string[] => [
  ...new Set(
    fieldsIn(fields).flatMap((field) => {
      if (!field.name || !holdsText(field)) {
        return [];
      }
      const name = prefix + field.name;
      if (field.localized) {
        return [name];
      }
      return CONTAINERS.includes(field.type)
        ? (field.type === "blocks" ? field.blocks : [field]).flatMap(
            (part: any) => TranslatableNames(part.fields, `${name}.`),
          )
        : [];
    }),
  ),
];

export const IsChosen = (name: string, chosen?: string[] | null): boolean =>
  !chosen?.length || chosen.some((c) => name === c || name.startsWith(`${c}.`));

/** `source` and `target` are the same version of a document in two languages. */
export const FindUnits = (
  fields: Field[],
  source: Data | undefined,
  target: Data | undefined,
  path = "",
  name = "",
  at: (string | number)[] = [],
): Unit[] =>
  fieldsIn(fields).flatMap((field): Unit[] => {
    const value = source?.[field.name];
    if (!field.name || !holdsText(field) || value === undefined) {
      return [];
    }
    const own = {
      path: path + field.name,
      name: name + field.name,
      at: [...at, field.name],
    };
    const other = target?.[field.name];
    if (field.localized) {
      return [{ ...own, field, source: value, target: other }];
    }
    if (field.type === "group") {
      return FindUnits(
        field.fields,
        value,
        other,
        `${own.path}.`,
        `${own.name}.`,
        own.at,
      );
    }
    if (!CONTAINERS.includes(field.type) || !Array.isArray(value)) {
      return [];
    }
    return value.flatMap((row, index) =>
      FindUnits(
        fieldsOfRow(field, row) || [],
        row,
        Array.isArray(other) ? other.find((r) => r?.id === row?.id) : undefined,
        `${own.path}.${row?.id ?? index}.`,
        `${own.name}.`,
        [...own.at, index],
      ),
    );
  });

/** Web and mail addresses, paths. */
const isAddress = (text: string): boolean =>
  /^(?:[a-z][a-z0-9+.-]*:|\/|#|www\.)\S*$/i.test(text) ||
  /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text);

/** Gives the translation of a text; both have marks and are escaped. */
type Translate = (text: string) => string;

const line = (text: string, translate: Translate): string => {
  const [, before, words, after] = /^(\s*)([\s\S]*?)(\s*)$/.exec(text)!;
  if (!HasWords(words) || isAddress(words)) {
    return text;
  }
  const translated = translate(Escape(words));
  if (/<[^>]*>/.test(translated)) {
    throw new Error("it has marks that aren't in the source text");
  }
  return before + Unescape(translated).trim() + after;
};

const plain = (text: string, translate: Translate): string =>
  text
    .split(/(\r?\n)/)
    .map((part, index) => (index % 2 ? part : line(part, translate)))
    .join("");

const nodes = (list: Node[], translate: Translate): Node[] => {
  if (list.some(IsLeaf)) {
    const filled = list.filter((n) => !IsLeaf(n) || n.text);
    const [only] = filled;
    if (filled.length === 1 && IsLeaf(only)) {
      // The whole paragraph is bold: no mark needed.
      return only.code
        ? list
        : [{ ...only, text: plain(only.text, translate) }];
    }
    const { text } = ToMarkedText(list);
    return HasWords(text.replace(/<[^>]*>/g, ""))
      ? FromMarkedText(translate(text), list)
      : list;
  }
  return list.map((node) => {
    const element = node as Element & { fields?: Data };
    return {
      ...element,
      ...(Array.isArray(element.children)
        ? { children: nodes(element.children, translate) }
        : {}),
      // An image in the text.
      ...(Array.isArray(element.fields?.caption)
        ? {
            fields: {
              ...element.fields,
              caption: nodes(element.fields!.caption, translate),
            },
          }
        : {}),
    };
  });
};

/** A copy of the value with its texts translated, always in the same order. */
export const TranslateValue = (
  field: any,
  value: any,
  translate: Translate,
): unknown => {
  switch (field.type) {
    case "text":
    case "textarea":
      return Array.isArray(value)
        ? value.map((v) => plain(String(v), translate))
        : typeof value === "string"
          ? plain(value, translate)
          : value;
    case "richText":
      return Array.isArray(value) ? nodes(value, translate) : value;
    case "group":
      return value && typeof value === "object"
        ? translateRow(field.fields, value, translate)
        : value;
    case "array":
    case "blocks":
      return Array.isArray(value)
        ? value.map((row) => {
            // Each language has rows of its own here.
            const rest = { ...row };
            delete rest.id;
            return translateRow(fieldsOfRow(field, row), rest, translate);
          })
        : value;
    default:
      return value;
  }
};

const translateRow = (
  fields: Field[] | undefined,
  row: Data,
  translate: Translate,
): Data => {
  const result = { ...row };
  for (const field of fieldsIn(fields)) {
    if (!field.name || result[field.name] === undefined) {
      continue;
    }
    if (isHidden(field)) {
      // Made from the other fields when the document is saved.
      delete result[field.name];
    } else {
      result[field.name] = TranslateValue(field, row[field.name], translate);
    }
  }
  return result;
};

export const TextsOf = (unit: Unit): string[] => {
  const texts: string[] = [];
  TranslateValue(unit.field, unit.source, (text) => {
    texts.push(text);
    return text;
  });
  return texts;
};

/** Throws an Error, for a person, when a text is missing or its marks don't fit. */
export const WithTexts = (unit: Unit, translated: unknown[]): unknown => {
  let index = 0;
  return TranslateValue(unit.field, unit.source, (text) => {
    const translation = translated[index++];
    if (typeof translation !== "string" || !translation.trim()) {
      throw new Error(`the translation of a text is missing: ${shorten(text)}`);
    }
    return translation;
  });
};

export const shorten = (text: string): string =>
  text.length > 80 ? `${text.slice(0, 80)}…` : text;

const sorted = (value: unknown): unknown => {
  if (Array.isArray(value)) {
    return value.map(sorted);
  }
  if (value && typeof value === "object" && !(value instanceof Date)) {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([key, v]) => key !== "id" && v !== undefined && v !== null)
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([key, v]) => [key, sorted(v)]),
    );
  }
  return value;
};

/** The same for the same content; IDs of rows don't count. */
export const Fingerprint = (value: unknown): string =>
  createHash("sha256")
    .update(JSON.stringify(sorted(value)) ?? "")
    .digest("hex")
    .slice(0, 32);

export const IsEmptyValue = (field: any, value: unknown): boolean => {
  if (value === undefined || value === null || value === "") {
    return true;
  }
  let hasText = false;
  if (Array.isArray(value) || typeof value === "object") {
    if (field.type !== "richText" && CONTAINERS.includes(field.type)) {
      return Array.isArray(value)
        ? value.length === 0
        : Object.keys(sorted(value) as object).length === 0;
    }
    JSON.stringify(value, (key, v) => {
      hasText ||= (key === "text" && Boolean(v)) || key === "relationTo";
      return v;
    });
    return !hasText;
  }
  return false;
};
