import type { Field, PayloadRequest } from "mzinga/types";
import { AsCaller, UpdateAs } from "../ingestion/SaveAs";
import type { SaveAs } from "../pipelines/PipelineModel";
import {
  FindUnits,
  Fingerprint,
  IsChosen,
  IsEmptyValue,
  TextsOf,
  TranslatableNames,
  Unit,
  WithTexts,
} from "./TextUnits";
import { ReadMemory, Remembered, WriteMemory } from "./TranslationMemory";

/** For the caller: the text says what to change. */
export class TranslationError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}

export const MAX_TRANSLATED_CHARACTERS = 1_000_000;
const MAX_TEXTS_AT_ONCE = 50;

export type Subject = {
  id: string | number;
  from: string;
  to: string;
  fields?: string[] | null;
  replaceCorrections?: boolean | null;
};

/** Why a field keeps the text it has. */
export type Left = {
  field: string;
  reason: "corrected" | "unchanged" | "changed";
};

type Wanted = { path: string; source: string };
export type Texts = {
  id: string | number;
  units: Wanted[];
  batches: { texts: { id: string; text: string }[] }[];
  left: Left[];
};

type State = { units: Unit[]; memory: Remembered[]; target: any };

const read = async (
  req: PayloadRequest,
  slug: string,
  { id, from, to }: Subject,
): Promise<State> => {
  const { fields } = req.payload.collections[slug].config;
  const inLanguage = (locale: string) =>
    req.payload.findByID({
      ...AsCaller(req, slug, id),
      draft: true,
      locale,
      fallbackLocale: false as any,
    }) as Promise<any>;
  const source = await inLanguage(from);
  const target = await inLanguage(to);
  if (source.updatedAt !== target.updatedAt) {
    // Saved between the two: the next attempt gets one version.
    throw new TranslationError("The document was just changed.", 409);
  }
  return {
    units: FindUnits(fields as Field[], source, target),
    memory: await ReadMemory(req.payload, slug, id, to),
    target,
  };
};

/** Why this one isn't translated, or null. */
const reasonToLeave = (
  unit: Unit,
  memory: Remembered[],
  replaceCorrections: boolean,
): Left["reason"] | null => {
  const known = memory.find((m) => m.path === unit.path);
  if (IsEmptyValue(unit.field, unit.target)) {
    return null;
  }
  const now = Fingerprint(unit.target);
  if (known?.source === Fingerprint(unit.source) && now === known.written[0]) {
    return "unchanged";
  }
  return known?.written.includes(now) || replaceCorrections
    ? null
    : "corrected";
};

const inBatches = (
  texts: { id: string; text: string }[],
  maxCharacters: number,
): Texts["batches"] => {
  const batches: Texts["batches"] = [];
  let size = 0;
  for (const text of texts) {
    // As JSON in UTF-8, which is what the providers count.
    const own = Buffer.byteLength(JSON.stringify(text.text)) + 20;
    const last = batches[batches.length - 1];
    if (
      !last ||
      last.texts.length >= MAX_TEXTS_AT_ONCE ||
      size + own > maxCharacters
    ) {
      batches.push({ texts: [text] });
      size = own;
    } else {
      last.texts.push(text);
      size += own;
    }
  }
  return batches;
};

/** The texts that need a translation. */
export const TextsToTranslate = async (
  req: PayloadRequest,
  slug: string,
  subject: Subject,
  maxCharacters: number,
): Promise<Texts> => {
  const names = TranslatableNames(
    req.payload.collections[slug].config.fields as Field[],
  );
  if (!names.length) {
    throw new TranslationError(`"${slug}" has no texts with languages.`);
  }
  const unknown = (subject.fields || []).filter(
    (f) => !names.some((name) => IsChosen(name, [f])),
  );
  if (unknown.length) {
    throw new TranslationError(
      `No texts with languages in: ${unknown.join(", ")}. Use: ${names.join(", ")}.`,
    );
  }
  const { units, memory } = await read(req, slug, subject);
  const result: Texts = { id: subject.id, units: [], batches: [], left: [] };
  const texts: { id: string; text: string }[] = [];
  let characters = 0;
  for (const unit of units) {
    if (
      !IsChosen(unit.name, subject.fields) ||
      IsEmptyValue(unit.field, unit.source)
    ) {
      continue;
    }
    const reason = reasonToLeave(
      unit,
      memory,
      Boolean(subject.replaceCorrections),
    );
    if (reason) {
      result.left.push({ field: unit.name, reason });
      continue;
    }
    const index = result.units.length;
    result.units.push({ path: unit.path, source: Fingerprint(unit.source) });
    TextsOf(unit).forEach((text, i) => {
      characters += text.length;
      texts.push({ id: `${index}.${i}`, text });
    });
  }
  if (characters > MAX_TRANSLATED_CHARACTERS) {
    throw new TranslationError(
      `The document is too long to translate: at most ${MAX_TRANSLATED_CHARACTERS} characters.`,
    );
  }
  return { ...result, batches: inBatches(texts, maxCharacters) };
};

/** An AI's answer: one JSON object with the texts by ID, maybe between marks. */
export const ReadAnswer = (answer: unknown): Record<string, unknown> => {
  const start = String(answer).indexOf("{");
  const end = String(answer).lastIndexOf("}");
  try {
    const value = JSON.parse(String(answer).slice(start, end + 1));
    if (value && typeof value === "object" && !Array.isArray(value)) {
      return value;
    }
  } catch {
    // Said below.
  }
  throw new TranslationError(
    `The AI didn't answer with the translated texts: ${String(answer).slice(0, 200)}`,
    422,
  );
};

export type Saved = {
  id: string | number;
  language: string;
  written: string[];
  left: Left[];
};

/** Puts the texts into the target language and saves the document. */
export const SaveTranslation = async (
  req: PayloadRequest,
  slug: string,
  subject: Subject,
  wanted: Wanted[],
  texts: Map<string, unknown>,
  saveAs: SaveAs,
): Promise<Saved> => {
  const { units, memory, target } = await read(req, slug, subject);
  const result: Saved = {
    id: subject.id,
    language: subject.to,
    written: [],
    left: [],
  };
  const written: { unit: Unit; source: string }[] = [];
  const data: Record<string, any> = {};
  wanted.forEach(({ path, source }, index) => {
    const unit = units.find((u) => u.path === path);
    if (!unit || Fingerprint(unit.source) !== source) {
      // The change that did this starts a translation of its own.
      result.left.push({
        field: unit?.name ?? path,
        reason: "changed",
      });
      return;
    }
    const reason = reasonToLeave(
      unit,
      memory,
      Boolean(subject.replaceCorrections),
    );
    if (reason) {
      result.left.push({ field: unit.name, reason });
      return;
    }
    let value: unknown;
    try {
      value = WithTexts(
        unit,
        TextsOf(unit).map((_, i) => texts.get(`${index}.${i}`)),
      );
    } catch (error) {
      throw new TranslationError(
        `${unit.name}: ${(error as Error).message}`,
        422,
      );
    }
    const [top, ...rest] = unit.at;
    data[top] ??= structuredClone(target[top] ?? {});
    if (rest.length) {
      let parent = data[top];
      for (const key of rest.slice(0, -1)) {
        parent = parent[key] ??= {};
      }
      parent[rest[rest.length - 1]] = value;
    } else {
      data[top] = value;
    }
    written.push({ unit, source });
    result.written.push(unit.name);
  });
  if (!written.length) {
    return result;
  }
  const local = {
    ...AsCaller(req, slug, subject.id),
    locale: subject.to,
    fallbackLocale: false as any,
  };
  await UpdateAs(req, local, data, saveAs);
  // As it is saved: hooks may have changed it.
  const after = await read(req, slug, subject);
  await WriteMemory(
    req.payload,
    slug,
    subject.id,
    subject.to,
    memory,
    written.map(({ unit, source }) => ({
      path: unit.path,
      source,
      target: Fingerprint(
        after.units.find((u) => u.path === unit.path)?.target,
      ),
    })),
    after.units.map((u) => u.path),
  );
  return result;
};
