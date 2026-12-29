import jsonata from "jsonata";
import { ChangesData } from "./Sql";

/**
 * Pipelines (KI1): what starts a run, what happens to the data and where the
 * result goes. Mzinga turns each one into a Kestra flow. No Mzinga imports, so
 * this is safe in the admin bundle and for the flow generator.
 */
export const PIPELINES_SLUG = "pipelines";

/** Pipelines exist only when `KESTRA_ENABLED` is on (default off). */
export const ArePipelinesEnabled = (
  env: Record<string, unknown> | undefined,
): boolean =>
  ["true", "1"].includes(
    String(env?.KESTRA_ENABLED ?? "")
      .trim()
      .toLowerCase(),
  );

export const TRIGGER_TYPES = ["event", "schedule", "amqp", "kafka"] as const;
export type TriggerType = (typeof TRIGGER_TYPES)[number];

export const EVENT_OPERATIONS = ["create", "update", "delete"] as const;
export type EventOperation = (typeof EVENT_OPERATIONS)[number];

export const HTTP_METHODS = ["POST", "PUT", "PATCH", "DELETE"] as const;
export const STEP_HTTP_METHODS = ["GET", ...HTTP_METHODS] as const;
export const RESPONSE_FORMATS = ["json", "text", "file"] as const;
export const EMAIL_FORMATS = ["text", "html"] as const;
const JSON_CONTENT_TYPES = [
  "application/json",
  "application/json-patch+json",
  "application/merge-patch+json",
] as const;
export const FORM_CONTENT_TYPE = "application/x-www-form-urlencoded";
/** A form whose fields can be files. */
export const MULTIPART_CONTENT_TYPE = "multipart/form-data";
/** The body is a file, sent with its own type. */
export const FILE_CONTENT_TYPE = "file";
export const CONTENT_TYPES = [
  ...JSON_CONTENT_TYPES,
  FORM_CONTENT_TYPE,
  "text/plain",
  "application/xml",
  MULTIPART_CONTENT_TYPE,
  FILE_CONTENT_TYPE,
] as const;
export const IsJsonContentType = (type: string): boolean =>
  (JSON_CONTENT_TYPES as readonly string[]).includes(type);

/** How an API says where the next page of a list is. */
export const PAGE_TYPES = [
  "link",
  "address",
  "cursor",
  "page",
  "offset",
] as const;
export type PageType = (typeof PAGE_TYPES)[number];
export const PAGE_PARAMETER_PLACES = ["query", "body"] as const;
export const DEFAULT_MAX_PAGES = 100;
export const MAX_PAGES = 1_000;

export const MAX_STEPS = 20;
/** Steps for each item of a list. */
export const MAX_ITEM_STEPS = 10;
export const MAX_ITEMS = 1_000;
/** Items of a "for each" that run at the same time. */
export const MAX_ITEMS_AT_ONCE = 8;
export const MAX_PAUSE_SECONDS = 60;
export const ITEM_ERROR_CHOICES = ["stop", "continue"] as const;
export const FILE_TASKS = [
  "load",
  "create",
  "read",
  "save",
  "markdown",
  "zip",
  "unzip",
] as const;
/** What a step does in the storage of a cloud. */
export const STORAGE_TASKS = ["list", "read", "write", "delete"] as const;
export type StorageTask = (typeof STORAGE_TASKS)[number];
export const MAX_FOUND = 1_000;
/** What a step does in a data lake. */
export const LAKE_TASKS = ["query", "load"] as const;
export type LakeTask = (typeof LAKE_TASKS)[number];
export const LAKE_RESULTS = ["rows", "csv", "json"] as const;
export const LAKE_FILE_FORMATS = ["csv", "json", "parquet"] as const;
export type FileTask = (typeof FILE_TASKS)[number];
/** What a step can create, by the end of the file name. */
export const CREATE_FORMATS = [
  "csv",
  "xlsx",
  "json",
  "xml",
  "parquet",
  "txt",
  "md",
  "html",
] as const;
export type CreateFormat = (typeof CREATE_FORMATS)[number];
export const READ_FORMATS = [
  "csv",
  "xlsx",
  "json",
  "xml",
  "parquet",
  "text",
  "base64",
] as const;
export type ReadFormat = (typeof READ_FORMATS)[number];
export const SEPARATORS = {
  comma: ",",
  semicolon: ";",
  tab: "\t",
  pipe: "|",
} as const;
export const ENCODINGS = ["utf-8", "windows-1252"] as const;
export const AI_TASKS = ["ask", "classify", "extract"] as const;
export type AiTask = (typeof AI_TASKS)[number];
export const DEFAULT_AI_TOKENS = 4_000;
export const MAX_AI_TOKENS = 64_000;
export const MAX_AI_CHOICES = 50;
export const FORMALITIES = ["default", "more", "less"] as const;
export type Formality = (typeof FORMALITIES)[number];
export const MAX_TARGET_LANGUAGES = 10;
export const MAX_PUBLICATIONS = 10;
export const MAX_RECIPIENTS = 50;
export const MAX_EXPRESSION_LENGTH = 20_000;

export type PipelineTrigger = {
  type: TriggerType;
  collectionSlug?: string | null;
  operations?: EventOperation[] | null;
  /** Languages whose changes start it; empty for all. */
  languages?: string[] | null;
  /** Its own changes start it too; off by default (K48). */
  ownChanges?: boolean | null;
  schedule?: string | null;
  timezone?: string | null;
  queue?: string | null;
  topic?: string | null;
  credential?: string | null;
  condition?: string | null;
};

/** An HTTP request, as a step or as a publication. */
export type PipelineHttpRequest = {
  url: string;
  headers?: { name: string; value: string }[] | null;
  credential?: string | null;
  /** JSONata that returns `{ path or url, query, headers, body }`, all optional. */
  request?: string | null;
  /** Of the body; empty: JSON. */
  contentType?: (typeof CONTENT_TYPES)[number] | null;
};

/** Reads all pages of a list; without a type, only one answer. */
export type PipelinePages = {
  type?: PageType | null;
  /** Field with the list; empty: the answer is the list. */
  items?: string | null;
  /** Field with the next address or cursor. */
  next?: string | null;
  /** Header with the next cursor, instead of a field. */
  nextHeader?: string | null;
  parameter?: string | null;
  parameterIn?: (typeof PAGE_PARAMETER_PLACES)[number] | null;
  first?: number | null;
  /** Field that is true while there are more pages. */
  more?: string | null;
  /** Field that is true on the last page. */
  last?: string | null;
  maxPages?: number | null;
};

type Conditional = {
  id?: string;
  /** JSONata: runs only when this is true. */
  condition?: string | null;
};

/** Fixed answers of an AI step: a class, or fields with a text each. */
export type PipelineAi = {
  task: AiTask;
  credential: string;
  /** One of the credential's models; empty: its first. */
  model?: string | null;
  /** JSONata that returns the text; empty: all that the step gets, as JSON. */
  input?: string | null;
  instructions?: string | null;
  classes?: string[] | null;
  fields?: { name: string; description?: string | null }[] | null;
  maxTokens?: number | null;
};

/**
 * Works with files. A file is `{ uri, name, type, size }`; the content stays
 * in Kestra's storage and is deleted with the run.
 */
export type PipelineFile = {
  task: FileTask;
  /** load, save. */
  collectionSlug?: string | null;
  /** JSONata, load: the ID of the document; save: one that gets a new file. */
  document?: string | null;
  /** JSONata, read, save, unzip: the file; empty: `file`. */
  file?: string | null;
  /** JSONata, zip: a list of files; empty: `files`. */
  files?: string | null;
  createFormat?: CreateFormat | null;
  readFormat?: ReadFormat | null;
  /** JSONata, create, markdown: what goes in; empty: all that the step gets. */
  content?: string | null;
  /** JSONata, create, zip. */
  fileName?: string | null;
  separator?: keyof typeof SEPARATORS | null;
  encoding?: (typeof ENCODINGS)[number] | null;
  /** Of an Excel file; empty: the first. */
  sheet?: string | null;
  /** JSONata, save: the other fields of the document. */
  data?: string | null;
};

/** Files in S3, Azure Blob Storage, Google Cloud Storage or Alibaba OSS. */
export type PipelineStorage = {
  task: StorageTask;
  /** Says which cloud it is. */
  credential: string;
  /** Bucket or container. */
  bucket: string;
  /** JSONata, read, write, delete: the name there, with its folders. */
  key?: string | null;
  /** JSONata, list: how the names start. */
  prefix?: string | null;
  /** JSONata, write: the file; empty: `file`. */
  file?: string | null;
};

/** Tables in BigQuery, Athena or MaxCompute. */
export type PipelineLake = {
  task: LakeTask;
  /** Says which system it is. */
  credential: string;
  /** Dataset (BigQuery), database (Athena) or project (MaxCompute). */
  database: string;
  /** query: one statement, with :names for the values. */
  sql?: string | null;
  /** JSONata, query: an object with the values; empty: all that the step gets. */
  values?: string | null;
  /** query: a list for the next step, or a file. */
  result?: (typeof LAKE_RESULTS)[number] | null;
  /** load. */
  table?: string | null;
  source?: "rows" | "file" | null;
  /** JSONata, load: a list of objects; empty: all that the step gets. */
  rows?: string | null;
  /** JSONata, load: the file; empty: `file`. Only BigQuery. */
  file?: string | null;
  fileFormat?: (typeof LAKE_FILE_FORMATS)[number] | null;
  /** load: the rows that are there go. Only BigQuery. */
  replace?: boolean | null;
};

/** An operation of a work tool, as a step or as a target. */
export type PipelineConnectorCall = {
  blockType: "connector";
  name?: string | null;
  system: string;
  operation: string;
  /** Empty: the default address of the system. */
  url?: string | null;
  credential?: string | null;
  /** By field: a text, or `{ jsonata }`. */
  values?: Record<string, string | { jsonata: string }> | null;
  acceptStatuses?: number[] | null;
};

type HttpStep = {
  blockType: "http";
  method: (typeof STEP_HTTP_METHODS)[number];
  responseFormat: (typeof RESPONSE_FORMATS)[number];
  acceptStatuses?: number[] | null;
  pages?: PipelinePages | null;
} & PipelineHttpRequest;

export type PipelineHttpStep = Conditional & { name: string } & HttpStep;

/** A step that does one thing; the only ones that "for each" can repeat. */
export type PipelineActionStep = Conditional & { name: string } & (
    | { blockType: "jsonata"; expression: string }
    | HttpStep
    | ({ blockType: "ai" } & PipelineAi)
    | ({ blockType: "file" } & PipelineFile)
    | ({ blockType: "storage" } & PipelineStorage)
    | ({ blockType: "lake" } & PipelineLake)
    | Omit<PipelineConnectorCall, "name">
  );

export type PipelineForEachStep = Conditional & {
  name: string;
  blockType: "forEach";
  /** JSONata that returns the list; empty: all that the step gets. */
  items?: string | null;
  steps: PipelineActionStep[];
  onItemError?: (typeof ITEM_ERROR_CHOICES)[number] | null;
  atOnce?: number | null;
  pauseSeconds?: number | null;
};

/** Writes a document in other languages, with DeepL or an AI. */
export type PipelineTranslateStep = Conditional & {
  name: string;
  blockType: "translate";
  collectionSlug: string;
  /** JSONata: the ID of the document; empty: the one of the event. */
  document?: string | null;
  from: string;
  to: string[];
  /** Names of fields; empty: every text that has languages. */
  fields?: string[] | null;
  /** DeepL, or a provider for AI steps. */
  credential: string;
  model?: string | null;
  /** For an AI, next to what Mzinga tells it. */
  instructions?: string | null;
  /** For DeepL. */
  glossary?: string | null;
  formality?: Formality | null;
  /** Also texts that a person corrected; off by default (K49). */
  replaceCorrections?: boolean | null;
  /** Empty: draft (K50). */
  saveAs?: SaveAs | null;
};

export type PipelineStep =
  PipelineActionStep | PipelineForEachStep | PipelineTranslateStep;

/** How a target "Mzinga" finds its record. */
export const RECORD_KEYS = ["externalId", "id"] as const;

/**
 * In collections with drafts. keep: a published document stays published, and
 * one with a draft gets a newer draft; draft: always a draft; publish:
 * publishes the document, with everything its draft has.
 */
export const SAVE_AS = ["keep", "draft", "publish"] as const;
export type SaveAs = (typeof SAVE_AS)[number];

export type PipelineToMzinga = {
  collectionSlug: string;
  /** externalId, the default: creates or changes; id: only changes. */
  findBy?: (typeof RECORD_KEYS)[number] | null;
  /** Language to write; empty: the default one. */
  language?: string | null;
  /** Only with findBy "id"; empty: keep. */
  saveAs?: SaveAs | null;
};

export type PipelinePublication = Conditional &
  (
    | ({ blockType: "mzinga" } & PipelineToMzinga)
    | ({
        blockType: "http";
        method: (typeof HTTP_METHODS)[number];
      } & PipelineHttpRequest)
    | PipelineConnectorCall
    | {
        blockType: "amqp";
        exchange?: string | null;
        routingKey?: string | null;
        /** JSONata that returns `{ routingKey, body }`. */
        message?: string | null;
        credential: string;
      }
    | {
        blockType: "kafka";
        topic: string;
        /** JSONata that returns `{ key, body }`. */
        message?: string | null;
        credential: string;
      }
    | {
        blockType: "email";
        to: string[];
        subject?: string | null;
        format?: (typeof EMAIL_FORMATS)[number] | null;
        /** JSONata that returns `{ subject, body }`. */
        message?: string | null;
        /** JSONata that returns a file or a list of files. */
        attachments?: string | null;
        credential: string;
      }
  );

export type Pipeline = {
  id: string;
  name: string;
  description?: string | null;
  enabled?: boolean | null;
  owner?: unknown;
  trigger: PipelineTrigger;
  steps?: PipelineStep[] | null;
  /** None is possible when the steps call an API. */
  publications?: PipelinePublication[] | null;
  onError?: { emails?: string[] | null; credential?: string | null } | null;
};

/** The trigger fields each type uses; the others are emptied on save. */
const TRIGGER_FIELDS: Record<TriggerType, (keyof PipelineTrigger)[]> = {
  event: ["collectionSlug", "operations", "languages", "ownChanges"],
  schedule: ["schedule", "timezone"],
  amqp: ["queue", "credential"],
  kafka: ["topic", "credential"],
};

/** `known`: the languages of this Mzinga; not given when they can't be read. */
export const ValidateLanguages = (
  value: unknown,
  known?: string[],
): true | string => {
  const list = (value as unknown[]) || [];
  if (
    !Array.isArray(list) ||
    !list.every((v) => typeof v === "string" && /^[A-Za-z0-9_-]{1,35}$/.test(v))
  ) {
    return "Use a list of languages, e.g. it, en.";
  }
  const unknown = known?.length
    ? list.filter((v) => !known.includes(v as string))
    : [];
  return unknown.length
    ? `Not a language of this Mzinga: ${unknown.join(", ")}. Use: ${known.join(", ")}.`
    : true;
};

/** What a translation writes: not the language it reads. */
export const ValidateTargetLanguages = (
  value: unknown,
  from: unknown,
  known?: string[],
): true | string => {
  const list = Array.isArray(value) ? value : value ? [value] : [];
  if (!list.length || list.length > MAX_TARGET_LANGUAGES) {
    return `Choose 1 to ${MAX_TARGET_LANGUAGES} languages.`;
  }
  return list.includes(from)
    ? "Translate into another language."
    : ValidateLanguages(list, known);
};

/** Names of fields, e.g. `title` or `body.columns.richText`. */
export const ValidateFieldNames = (value: unknown): true | string =>
  (Array.isArray(value) ? value : value ? [value] : []).every((name) =>
    /^[A-Za-z0-9_-]{1,100}(\.[A-Za-z0-9_-]{1,100}){0,9}$/.test(String(name)),
  )
    ? true
    : "Use the names of fields, e.g. title or body.";

export const ValidateGlossary = (value: unknown): true | string =>
  !value || /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(String(value))
    ? true
    : "Use the ID of the glossary, as DeepL gives it.";

/** Leaves nothing behind from a trigger type chosen before. */
export const CleanTrigger = (
  trigger: Partial<PipelineTrigger>,
): Partial<PipelineTrigger> => {
  const used = TRIGGER_FIELDS[trigger.type as TriggerType];
  if (!used) {
    return trigger;
  }
  const cleaned: Record<string, unknown> = { ...trigger };
  for (const field of Object.values(TRIGGER_FIELDS).flat()) {
    if (!used.includes(field)) {
      cleaned[field] = ["operations", "languages"].includes(field) ? [] : null;
    }
  }
  return cleaned as Partial<PipelineTrigger>;
};

export type Problem = { field: string; message: string };

/**
 * Kestra expressions can read every secret and send requests from inside the
 * cluster, so users never write them (K17).
 */
const KESTRA_EXPRESSION = /\{[{%#]/;

export const EXPRESSION_REFUSED =
  "{{, {% and {# are not allowed. In JSONata, put a space after the first brace.";

/** Every text in the definition, object keys included, that holds a Kestra expression. */
export const FindKestraExpressions = (value: unknown, path = ""): Problem[] => {
  if (typeof value === "string") {
    return KESTRA_EXPRESSION.test(value)
      ? [{ field: path, message: EXPRESSION_REFUSED }]
      : [];
  }
  if (!value || typeof value !== "object" || value instanceof Date) {
    return [];
  }
  return Object.entries(value).flatMap(([key, child]) => [
    ...(KESTRA_EXPRESSION.test(key)
      ? [{ field: path, message: EXPRESSION_REFUSED }]
      : []),
    ...FindKestraExpressions(child, path ? `${path}.${key}` : key),
  ]);
};

/**
 * A URL parser leaves out tabs and line breaks, which can hide an expression
 * from the check above.
 */
export const FixedUrlProblem = (url: string): string | null =>
  /[\s\p{Cc}]/u.test(url)
    ? "No spaces, tabs or line breaks in the URL."
    : FindKestraExpressions(new URL(url).href).length
      ? EXPRESSION_REFUSED
      : null;

const ITEM_STEP_TYPES = [
  "jsonata",
  "http",
  "connector",
  "ai",
  "file",
  "storage",
  "lake",
];
const STEP_TYPES = [...ITEM_STEP_TYPES, "forEach", "translate"];
const PUBLICATION_TYPES = [
  "mzinga",
  "http",
  "connector",
  "amqp",
  "kafka",
  "email",
];

/** Mzinga would save a block of an unknown type as an empty one. */
export const FindUnknownBlocks = (pipeline: any): Problem[] => {
  const unknown = (path: string, blocks: any, types: string[]): Problem[] =>
    (Array.isArray(blocks) ? blocks : []).flatMap((block, index) =>
      types.includes(block?.blockType)
        ? unknown(`${path}.${index}.steps`, block.steps, ITEM_STEP_TYPES)
        : [
            {
              field: `${path}.${index}.blockType`,
              message: `Use one of: ${types.join(", ")}.`,
            },
          ],
    );
  return [
    ...unknown("steps", pipeline?.steps, STEP_TYPES),
    ...unknown("publications", pipeline?.publications, PUBLICATION_TYPES),
  ];
};

const titleOf = (block: any): string | undefined => {
  switch (block?.blockType) {
    case "mzinga":
      return block.collectionSlug;
    case "amqp":
      return block.routingKey || block.exchange;
    case "kafka":
      return block.topic;
    case "connector":
      return block.name || `${block.system}: ${block.operation}`;
    case "email":
      return (Array.isArray(block.to) ? block.to : []).join(", ");
    default:
      return (
        block?.name || String(block?.url ?? "").replace(/^https?:\/\//, "")
      );
  }
};

/** The form shows `blockName` on a collapsed row: the step's name, or where a target sends. */
export const WithRowTitles = <T>(blocks: T): T =>
  Array.isArray(blocks)
    ? (blocks.map((block) => ({
        ...block,
        blockName: (titleOf(block) || "").slice(0, 120) || null,
        ...(block?.steps ? { steps: WithRowTitles(block.steps) } : {}),
      })) as T)
    : blocks;

/** A pipeline does something: it has a target, or a step that calls an API or saves a file. */
export const ValidatePublications = (
  value: unknown,
  steps: unknown,
): true | string => {
  // The form gives the number of rows.
  const count = Array.isArray(value) ? value.length : Number(value) || 0;
  if (count > MAX_PUBLICATIONS) {
    return `Use at most ${MAX_PUBLICATIONS} targets.`;
  }
  const callsApi = (list: any): boolean =>
    Array.isArray(list) &&
    list.some(
      (s) =>
        ["http", "connector", "translate"].includes(s?.blockType) ||
        (s?.blockType === "file" && s.task === "save") ||
        (s?.blockType === "storage" && ["write", "delete"].includes(s.task)) ||
        (s?.blockType === "lake" &&
          (s.task === "load" || ChangesData(s.sql))) ||
        callsApi(s?.steps),
    );
  return count > 0 || callsApi(steps)
    ? true
    : "Add a target, or a step that calls an API or saves a file.";
};

/** Syntax only: nothing is evaluated here. */
export const ValidateJsonata = (value: unknown): true | string => {
  if (typeof value !== "string" || !value.trim()) {
    return "A JSONata expression is required.";
  }
  if (value.length > MAX_EXPRESSION_LENGTH) {
    return `Use at most ${MAX_EXPRESSION_LENGTH} characters.`;
  }
  try {
    jsonata(value);
    return true;
  } catch (error) {
    const { message, position } = error as {
      message?: string;
      position?: number;
    };
    return `Not valid JSONata${
      typeof position === "number" ? ` (at character ${position})` : ""
    }: ${message}`;
  }
};

/**
 * Statuses a step passes on instead of failing, such as 404 for a lookup.
 * Only 4xx: 5xx answers are repeated.
 */
export const ValidateAcceptStatuses = (value: unknown): true | string => {
  const list = Array.isArray(value) ? value : value ? [value] : [];
  return list.every((v) => Number.isInteger(v) && v >= 400 && v <= 499)
    ? true
    : "Use statuses from 400 to 499.";
};

const hasControlCharacter = (value: string) => /\p{Cc}/u.test(value);

/** What "classify" chooses from; upper and lower case are the same. */
export const ValidateAiClasses = (value: unknown): true | string => {
  const list = (Array.isArray(value) ? value : []).map((v) => String(v).trim());
  if (list.length < 2 || list.length > MAX_AI_CHOICES) {
    return `Name 2 to ${MAX_AI_CHOICES} classes.`;
  }
  if (list.some((v) => !v || v.length > 100 || hasControlCharacter(v))) {
    return "Each class is one line of at most 100 characters.";
  }
  return new Set(list.map((v) => v.toLowerCase())).size === list.length
    ? true
    : "Each class must be there only once.";
};

export const ValidateAiFieldName = (value: unknown): true | string =>
  typeof value === "string" && /^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(value)
    ? true
    : "Use letters, digits and _, e.g. invoice_number.";

/** Which settings each way of paging has. */
export const PAGE_FIELDS: Record<PageType, (keyof PipelinePages)[]> = {
  link: [],
  address: ["next"],
  cursor: ["next", "nextHeader", "parameter", "parameterIn", "more", "last"],
  page: ["parameter", "parameterIn", "first", "more", "last"],
  offset: ["parameter", "parameterIn", "first", "more", "last"],
};

export const HasPageField = (pages: any, field: keyof PipelinePages): boolean =>
  Boolean(PAGE_FIELDS[pages?.type as PageType]?.includes(field));

/** Settings of a step that don't fit with reading all pages. */
export const FindPageProblems = (pipeline: any): Problem[] => {
  const find = (path: string, steps: any): Problem[] =>
    (Array.isArray(steps) ? steps : []).flatMap((step, index) => {
      const field = `${path}.${index}.pages.type`;
      const inner = find(`${path}.${index}.steps`, step?.steps);
      if (step?.blockType !== "http" || !step.pages?.type) {
        return inner;
      }
      return [
        ...(["GET", "POST"].includes(step.method || STEP_HTTP_METHODS[0])
          ? []
          : [{ field, message: "Only GET and POST can read all pages." }]),
        ...(["text", "file"].includes(step.responseFormat)
          ? [{ field, message: "All pages need answers in JSON." }]
          : []),
        ...([MULTIPART_CONTENT_TYPE, FILE_CONTENT_TYPE].includes(
          step.contentType,
        )
          ? [{ field, message: "A request with files has only one answer." }]
          : []),
        ...(step.pages.type !== "link" &&
        step.pages.type !== "address" &&
        step.pages.parameterIn === "body" &&
        (step.method !== "POST" ||
          !IsJsonContentType(step.contentType || CONTENT_TYPES[0]))
          ? [
              {
                field,
                message:
                  "A parameter in the body needs POST and a body in JSON.",
              },
            ]
          : []),
        ...inner,
      ];
    });
  return find("steps", pipeline?.steps);
};

export const ValidatePageNext = (value: unknown, pages: any): true | string => {
  if (!HasPageField(pages, "next")) {
    return true;
  }
  if (pages.type === "address") {
    return value ? true : "This field is required.";
  }
  return Boolean(value) !== Boolean(pages.nextHeader)
    ? true
    : "The cursor is in a field or in a header: fill in one of them.";
};

export const ValidatePageParameter = (
  value: unknown,
  pages: any,
): true | string =>
  value || !HasPageField(pages, "parameter") ? true : "This field is required.";

const CREDENTIAL_NAME = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;

/** Credentials are referenced by name; their values are never in a pipeline. */
export const ValidateCredentialName = (
  value: unknown,
  required: boolean,
): true | string => {
  if (value === undefined || value === null || value === "") {
    return required ? "A credential is required." : true;
  }
  return typeof value === "string" && CREDENTIAL_NAME.test(value)
    ? true
    : "Use the credential's name: 1 to 63 lower-case letters, digits and dashes.";
};

const CONTROL_CHARACTERS = /\p{Cc}/u;

/** Queues, exchanges and routing keys (AMQP allows 255 bytes). */
export const ValidateAmqpName = (
  value: unknown,
  required: boolean,
): true | string => {
  if (value === undefined || value === null || value === "") {
    return required ? "This field is required." : true;
  }
  return typeof value === "string" &&
    new TextEncoder().encode(value).length <= 255 &&
    !CONTROL_CHARACTERS.test(value)
    ? true
    : "Use at most 255 bytes and no control characters.";
};

export const ValidateTopic = (value: unknown): true | string =>
  typeof value === "string" &&
  /^[A-Za-z0-9._-]{1,249}$/.test(value) &&
  value !== "." &&
  value !== ".."
    ? true
    : "Use 1 to 249 letters, digits, dots, underscores and dashes.";

const EMAIL = /^[^\s@,;<>"]+@[^\s@,;<>"]+$/;

export const ValidateRecipients = (
  value: unknown,
  required: boolean,
): true | string => {
  const list = Array.isArray(value) ? value : value ? [value] : [];
  if (!list.length) {
    return required ? "At least one email address is required." : true;
  }
  if (list.length > MAX_RECIPIENTS) {
    return `Use at most ${MAX_RECIPIENTS} email addresses.`;
  }
  const invalid = list.filter((v) => typeof v !== "string" || !EMAIL.test(v));
  return invalid.length ? `Not an email address: ${invalid.join(", ")}` : true;
};

const HEADER_NAME = /^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/;
const SECRET_HEADER = /authorization|cookie|api-?key|token|secret|password/i;
/** Set by the generated flow or by the HTTP client. */
export const RESERVED_HEADERS = [
  "host",
  "content-length",
  "content-type",
  "transfer-encoding",
  "connection",
  "idempotency-key",
  "x-mzinga-hops",
  "x-mzinga-origin",
  "x-correlation-id",
];

export const ValidateHeaderNameSyntax = (value: unknown): true | string => {
  if (typeof value !== "string" || !HEADER_NAME.test(value)) {
    return "Not a valid header name.";
  }
  return RESERVED_HEADERS.includes(value.toLowerCase())
    ? `"${value}" is set by Mzinga.`
    : true;
};

export const ValidateHeaderName = (value: unknown): true | string => {
  const valid = ValidateHeaderNameSyntax(value);
  if (valid !== true) {
    return valid;
  }
  // Header values are readable by everyone who can read the pipeline.
  if (SECRET_HEADER.test(value as string)) {
    return `"${value}" looks like a secret: use a credential.`;
  }
  return true;
};

export const ValidateHeaderValue = (value: unknown): true | string =>
  typeof value === "string" && value && !CONTROL_CHARACTERS.test(value)
    ? true
    : "A value without line breaks is required.";
