import type { Response } from "express";
import type { Endpoint } from "mzinga/config";
import type { PayloadRequest } from "mzinga/types";
import { errorMessage } from "../ingestion/UpsertEndpoint";
import { SAVE_AS } from "../pipelines/PipelineModel";
import type { SaveAs } from "../pipelines/PipelineModel";
import { MZingaLogger } from "../utils/MZingaLogger";
import {
  ReadAnswer,
  SaveTranslation,
  Subject,
  TextsToTranslate,
  TranslationError,
} from "./Translation";

/** DeepL takes 128 KiB for a request, with everything around the texts. */
export const DEFAULT_BATCH = 100_000;

const subjectOf = (req: PayloadRequest): Subject => {
  const { id, from, to, fields, replaceCorrections } = req.body || {};
  if ((typeof id !== "string" || !id.trim()) && typeof id !== "number") {
    throw new TranslationError('"id" is required.');
  }
  const { localization } = req.payload.config;
  const languages = localization ? localization.localeCodes : [];
  for (const language of [from, to]) {
    if (!languages.includes(language)) {
      throw new TranslationError(
        `Not a language of this Mzinga: ${language}. Use: ${languages.join(", ")}.`,
      );
    }
  }
  if (from === to) {
    throw new TranslationError("Translate into another language.");
  }
  if (
    fields !== undefined &&
    fields !== null &&
    (!Array.isArray(fields) || fields.some((f) => typeof f !== "string"))
  ) {
    throw new TranslationError('"fields" must be a list of names.');
  }
  return { id, from, to, fields, replaceCorrections };
};

const isWanted = (value: any): value is { path: string; source: string } =>
  typeof value?.path === "string" && typeof value?.source === "string";

const save = (req: PayloadRequest, slug: string) => {
  const subject = subjectOf(req);
  const { units, texts, answers, saveAs = "draft" } = req.body || {};
  if (!Array.isArray(units) || !units.every(isWanted)) {
    throw new TranslationError('"units" must be the one of the first call.');
  }
  if (!SAVE_AS.includes(saveAs)) {
    throw new TranslationError(`saveAs must be one of: ${SAVE_AS.join(", ")}.`);
  }
  const byId = new Map<string, unknown>();
  for (const entry of Array.isArray(texts) ? texts : []) {
    byId.set(String(entry?.id), entry?.text);
  }
  for (const answer of Array.isArray(answers) ? answers : []) {
    Object.entries(ReadAnswer(answer)).forEach(([id, text]) =>
      byId.set(id, text),
    );
  }
  return SaveTranslation(req, slug, subject, units, byId, saveAs as SaveAs);
};

const texts = (req: PayloadRequest, slug: string) => {
  const size = Number(req.body?.maxCharacters);
  return TextsToTranslate(
    req,
    slug,
    subjectOf(req),
    size > 0 ? Math.min(size, DEFAULT_BATCH) : DEFAULT_BATCH,
  );
};

const answer =
  (
    slug: string,
    run: (req: PayloadRequest, slug: string) => Promise<unknown>,
  ) =>
  async (req: PayloadRequest, res: Response): Promise<void> => {
    res.set("Cache-Control", "no-store");
    const refuse = (status: number, message: string) => {
      res.status(status).json({ errors: [{ message }] });
    };
    if (!req.user) {
      refuse(401, "Unauthorized");
      return;
    }
    try {
      res.status(200).json(await run(req, slug));
    } catch (error) {
      const status = Number((error as { status?: unknown })?.status) || 500;
      if (status >= 500) {
        MZingaLogger.Instance?.error(
          `[TRANSLATION] ${slug}: ${errorMessage(error)}`,
        );
      }
      refuse(
        status,
        status >= 500
          ? "The translation couldn't be completed."
          : errorMessage(error),
      );
    }
  };

/**
 * For the translation step of pipelines, in two calls, with the rights of the
 * caller:
 *
 * POST /api/<slug>/translation/texts: the texts that need a translation.
 * POST /api/<slug>/translation: checks the translated ones and saves them.
 */
export const TranslationEndpoints = (slug: string): Endpoint[] => [
  {
    path: "/translation/texts",
    method: "post",
    handler: answer(slug, texts) as Endpoint["handler"],
  },
  {
    path: "/translation",
    method: "post",
    handler: answer(slug, save) as Endpoint["handler"],
  },
];
