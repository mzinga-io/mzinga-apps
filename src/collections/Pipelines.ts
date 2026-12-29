import type { CredentialUse } from "../pipelines/CredentialModel";
import httpStatus from "http-status";
import APIError from "mzinga/dist/errors/APIError";
import ValidationError from "mzinga/dist/errors/ValidationError";
import type {
  Block,
  CollectionAfterChangeHook,
  CollectionAfterReadHook,
  CollectionBeforeChangeHook,
  CollectionBeforeValidateHook,
  CollectionConfig,
  Field,
  TextField,
} from "mzinga/types";
import JsonataField from "../components/fields/JsonataField";
import PipelineActivationField, {
  PipelineActivationCell,
} from "../components/fields/PipelineActivationField";
import PipelineCredentialField from "../components/fields/PipelineCredentialField";
import PipelineInputHelpField from "../components/fields/PipelineInputHelpField";
import PipelineLanguagesField from "../components/fields/PipelineLanguagesField";
import PipelineOperationField from "../components/fields/PipelineOperationField";
import PipelineRunsField from "../components/fields/PipelineRunsField";
import PipelineValuesField from "../components/fields/PipelineValuesField";
import { ValidateDatabase, ValidateTable } from "../pipelines/Sql";
import { CheckUrlPolicy } from "../events/subscriptions/SubscriptionModel";
import {
  CollectionSlugField,
  ValidateCollectionSlug,
} from "../fields/CollectionSlugField";
import { GetIngestionSettings } from "../ingestion/IngestionSettings";
import {
  PIPELINE_CREDENTIALS_SLUG,
  ValidateBucket,
} from "../pipelines/CredentialModel";
import { ActivationOf, PipelineState } from "../pipelines/PipelineState";
import { MZingaLogger } from "../utils/MZingaLogger";
import {
  CONNECTORS,
  ConnectorOf,
  FindConnectorProblems,
  FindValueProblems,
  OperationOf,
} from "../pipelines/connectors";
import { CredentialProblems } from "../pipelines/PipelineCredentialCheck";
import {
  Formality,
  ValidateFieldNames,
  ValidateGlossary,
  ValidateTargetLanguages,
  AI_TASKS,
  AiTask,
  StorageTask,
  LakeTask,
  LAKE_RESULTS,
  LAKE_FILE_FORMATS,
  CleanTrigger,
  CONTENT_TYPES,
  CREATE_FORMATS,
  DEFAULT_AI_TOKENS,
  DEFAULT_MAX_PAGES,
  EMAIL_FORMATS,
  ENCODINGS,
  EVENT_OPERATIONS,
  FILE_CONTENT_TYPE,
  FileTask,
  FindKestraExpressions,
  FixedUrlProblem,
  FindPageProblems,
  FindUnknownBlocks,
  HasPageField,
  HTTP_METHODS,
  ITEM_ERROR_CHOICES,
  MAX_AI_CHOICES,
  MAX_AI_TOKENS,
  MAX_ITEMS,
  MAX_EXPRESSION_LENGTH,
  MAX_ITEMS_AT_ONCE,
  MAX_ITEM_STEPS,
  MAX_PAGES,
  MAX_PAUSE_SECONDS,
  MAX_PUBLICATIONS,
  MAX_STEPS,
  MULTIPART_CONTENT_TYPE,
  PAGE_PARAMETER_PLACES,
  PageType,
  PipelinePages,
  READ_FORMATS,
  RESPONSE_FORMATS,
  SEPARATORS,
  STEP_HTTP_METHODS,
  ValidateAcceptStatuses,
  ValidateAiClasses,
  ValidateAiFieldName,
  PIPELINES_SLUG,
  RECORD_KEYS,
  SAVE_AS,
  TRIGGER_TYPES,
  ValidateAmqpName,
  ValidateCredentialName,
  ValidateHeaderName,
  ValidateHeaderNameSyntax,
  ValidateLanguages,
  ValidateHeaderValue,
  ValidateJsonata,
  ValidatePageNext,
  ValidatePageParameter,
  ValidatePublications,
  ValidateRecipients,
  ValidateTopic,
  WithRowTitles,
} from "../pipelines/PipelineModel";
import {
  DEFAULT_TIMEZONE,
  ValidateSchedule,
  ValidateTimezone,
} from "../scheduler/CronSchedule";
import { AccessUtils, Roles } from "../utils/AccessUtils";
import { HelpField, HelpInList } from "../components/HelpLink";
import { Slugs } from "./Slugs";

const access = new AccessUtils();

/** Set by beforeChange, which a version restore doesn't run. */
const CHECKED_CONTEXT = "mzingaPipelineChecked";

/**
 * Only admins can use these in a pipeline, or change a pipeline that uses one:
 * whoever can define pipelines would otherwise see what only admins may.
 */
export const ADMINISTRATION_COLLECTIONS: string[] = [
  Slugs.Users,
  Slugs.Roles,
  Slugs.ApiClients,
  Slugs.AccessRules,
  Slugs.EventSubscriptions,
  Slugs.AuditLog,
  Slugs.AdminDBIndexes,
  Slugs.CustomEntities,
  Slugs.ScheduledTasks,
  Slugs.Communications,
  Slugs.Organizations,
  Slugs.Projects,
  Slugs.Environments,
  Slugs.Assets,
  PIPELINES_SLUG,
  PIPELINE_CREDENTIALS_SLUG,
];

// Collection configs are also bundled in the admin UI, where process may be undefined.
const serverEnv = (): Record<string, unknown> =>
  typeof process !== "undefined" ? process.env || {} : {};

const idOf = (value: any): unknown =>
  value && typeof value === "object" && "id" in value ? value.id : value;

/** Refuses unknown steps, pages that can't be read, and Kestra expressions in every text (K17). */
export const CheckDefinition: CollectionBeforeValidateHook = ({ data }) => {
  if (!data) {
    return data;
  }
  // Not part of the definition: the form sends back what it was shown.
  delete data.activation;
  const problems = [
    ...FindUnknownBlocks(data),
    ...FindKestraExpressions(data),
    ...FindPageProblems(data),
    ...FindConnectorProblems(data),
  ];
  if (problems.length) {
    throw new ValidationError(problems);
  }
  for (const field of ["steps", "publications"]) {
    if (data[field]) {
      data[field] = WithRowTitles(data[field]);
    }
  }
  return data.trigger
    ? { ...data, trigger: CleanTrigger(data.trigger) as any }
    : data;
};

/**
 * The owner is who created the pipeline; only `admin` and `pipelines-admin`
 * can choose or change it (K11).
 */
export const SetOwner: CollectionBeforeChangeHook = ({
  data,
  originalDoc,
  operation,
  req,
}) => {
  const { user } = req as any;
  // No user: Mzinga's own code, through the Local API.
  if (user) {
    const isPerson = user.collection === Slugs.Users;
    const managesAll = access.GetIsPipelinesAdmin({ req } as any);
    if (operation === "create") {
      if (!managesAll && !isPerson) {
        throw new APIError(
          "Pipelines of a custom role belong to a user: an API client needs the pipelines-admin role to create one.",
          httpStatus.FORBIDDEN,
        );
      }
      if (!managesAll || (!data.owner && isPerson)) {
        data.owner = user.id;
      }
    } else if (!managesAll) {
      data.owner = idOf(originalDoc?.owner) ?? null;
    }
  }
  if (req.context) {
    req.context[CHECKED_CONTEXT] = true;
  }
  return data;
};

/**
 * Every credential exists, fits where it is used, and belongs to the caller
 * or is already used by this pipeline.
 */
export const CheckCredentials: CollectionBeforeChangeHook = async ({
  data,
  originalDoc,
  req,
}) => {
  const problems = await CredentialProblems(
    { ...originalDoc, ...data },
    originalDoc,
    req,
  );
  if (problems.length) {
    throw new ValidationError(problems);
  }
  return data;
};

/** Read from the sync's own state: saving it here would make versions and events. */
export const AddActivation: CollectionAfterReadHook = async ({ doc, req }) => {
  if (!req?.payload || !doc?.id) {
    return doc;
  }
  let states = new Map<string, any>();
  try {
    states = await PipelineState.Cached(req.payload);
  } catch (error) {
    MZingaLogger.Instance?.warn(
      `[PIPELINES] Could not read the state of the flows: ${error}`,
    );
  }
  // Not a copy: in lists, core drops it when a later hook returns nothing.
  doc.activation = ActivationOf(doc, states);
  return doc;
};

type ValidateArgs = {
  siblingData?: any;
  user?: { roles?: string[] } | null;
  payload?: { collections?: Record<string, { config: any }> };
};

const ADMIN_ONLY = "Only admins can use this collection in a pipeline.";

/** No user: Mzinga's own code, through the Local API. */
const canUseAdministration = (user: ValidateArgs["user"]): boolean =>
  !user || Boolean(user.roles?.includes(Roles.Admin));

export const UsesAdministrationCollection = (pipeline: any): boolean => {
  const uses = (part: any): boolean =>
    ADMINISTRATION_COLLECTIONS.includes(part?.collectionSlug) ||
    (part?.steps || []).some(uses);
  return [
    pipeline?.trigger,
    ...(pipeline?.steps || []),
    ...(pipeline?.publications || []),
  ].some(uses);
};

export const ValidatePipelineCollection = (
  value: unknown,
  args?: ValidateArgs,
): string | true =>
  ADMINISTRATION_COLLECTIONS.includes(value as string) &&
  !canUseAdministration(args?.user)
    ? ADMIN_ONLY
    : ValidateCollectionSlug()(value, args);

/**
 * Restoring a version brings back the definition, not who owned the pipeline
 * then or whether it was running.
 */
export const KeepStateOnRestore: CollectionAfterChangeHook = async ({
  doc,
  previousDoc,
  operation,
  req,
}) => {
  if (
    operation !== "update" ||
    req.context?.[CHECKED_CONTEXT] ||
    !previousDoc
  ) {
    return doc;
  }
  // A restore skips validation. Throwing here undoes it.
  if (UsesAdministrationCollection(doc) && !canUseAdministration(req.user)) {
    throw new APIError(ADMIN_ONLY, httpStatus.FORBIDDEN);
  }
  const problems = await CredentialProblems(
    { ...doc, enabled: previousDoc.enabled },
    previousDoc,
    req,
  );
  if (problems.length) {
    throw new ValidationError(problems);
  }
  const state = {
    owner: idOf(previousDoc.owner) ?? null,
    enabled: previousDoc.enabled === true,
  };
  if (
    String(idOf(doc.owner) ?? "") !== String(state.owner ?? "") ||
    (doc.enabled === true) !== state.enabled
  ) {
    await req.payload.db.updateOne({
      collection: PIPELINES_SLUG,
      id: doc.id,
      data: state,
      req,
    });
  }
  return { ...doc, ...state };
};

/** The collection must accept writes by external ID: that makes retries safe. */
export const ValidateTargetCollection = (
  value: unknown,
  args?: ValidateArgs,
): string | true => {
  const valid = ValidatePipelineCollection(value, args);
  if (
    valid !== true ||
    !args?.payload?.collections ||
    // By Mzinga ID, every collection is possible.
    args.siblingData?.findBy === "id"
  ) {
    return valid;
  }
  const settings = GetIngestionSettings(
    args.payload.collections[value as string].config,
  );
  return settings && !("error" in settings)
    ? true
    : `"${value}" can't be written to by external ID: set custom.externalIdField in its definition, or find the record by its Mzinga ID.`;
};

/** Only while the step does one of these things. */
const fileTaskIs =
  (...tasks: FileTask[]) =>
  (_: unknown, siblingData: any) =>
    tasks.includes(siblingData?.task);

const ValidateFileCollection = (
  value: unknown,
  args?: ValidateArgs,
): string | true => {
  if (!["load", "save"].includes(args?.siblingData?.task)) {
    return true;
  }
  const valid = ValidatePipelineCollection(value, args);
  const config = args?.payload?.collections?.[value as string]?.config;
  return valid === true && config && !config.upload
    ? `"${value}" has no files.`
    : valid;
};

/** Required, but only for some tasks and formats. */
const neededWhen =
  (needed: (siblingData: any) => boolean, message: string) =>
  (value: unknown, { siblingData }: any): true | string =>
    value || !needed(siblingData) ? true : message;

const triggerIs =
  (...types: string[]) =>
  (_: unknown, siblingData: any) =>
    types.includes(siblingData?.type);

/** Validates only while the trigger has one of these types. */
const forTrigger =
  (types: string[], validate: (value: unknown, args: any) => true | string) =>
  (value: unknown, args: any): true | string =>
    types.includes(args?.siblingData?.type) ? validate(value, args) : true;

/** `kind`: the credentials offered; "trigger" follows the trigger's type. */
const credentialField = (
  kind: CredentialUse["kind"] | "trigger",
  required: boolean,
  description?: string,
  field: Partial<TextField> = {},
): Field =>
  ({
    name: "credential",
    type: "text",
    validate: ((value: unknown) =>
      ValidateCredentialName(value, required)) as any,
    custom: { kind, optional: !required },
    ...field,
    admin: {
      ...field.admin,
      description,
      components: { Field: PipelineCredentialField },
    },
  }) as Field;

const pipelineCollection = (description?: string): any => ({
  ...CollectionSlugField({ description }),
  validate: ValidatePipelineCollection,
  custom: { adminOnly: ADMINISTRATION_COLLECTIONS },
});

const triggerCollection = pipelineCollection();

const optionalJsonata = (
  name: string,
  label: string,
  description: string,
): Field => ({
  name,
  label,
  type: "code",
  validate: ((value: unknown) =>
    value ? ValidateJsonata(value) : true) as any,
  admin: { description, components: { Field: JsonataField } },
});

const stepCondition = optionalJsonata(
  "condition",
  "Only when (JSONata)",
  "Optional. When this isn't true, the step doesn't run, and the next step gets what this one got.",
);
const targetCondition = optionalJsonata(
  "condition",
  "Only when (JSONata)",
  "Optional. Sent only when this is true.",
);

const messageField = (description: string): Field =>
  optionalJsonata("message", "Message (JSONata)", description);

/** The same for a step that calls an API and for a publication. */
const requestFields = (methods: readonly string[]): Field[] => [
  {
    name: "url",
    label: "URL",
    type: "text",
    required: true,
    validate: ValidateHttpUrl as any,
    admin: { description: "The server and the fixed part of the path." },
  },
  {
    name: "method",
    type: "select",
    required: true,
    defaultValue: methods[0],
    options: [...methods],
  },
  {
    name: "headers",
    type: "array",
    maxRows: 20,
    admin: { description: "Fixed headers. Secrets go in a credential." },
    fields: [
      {
        type: "row",
        fields: [
          {
            name: "name",
            type: "text",
            required: true,
            validate: ValidateHeaderName as any,
          },
          {
            name: "value",
            type: "text",
            required: true,
            validate: ValidateHeaderValue as any,
          },
        ],
      },
    ],
  },
  credentialField("http", false, "Optional. How to sign in to the API."),
  optionalJsonata(
    "request",
    "Variable parts (JSONata)",
    'Optional. Returns any of path (added to the URL), query, headers and body, e.g. { "path": "/" & code, "query": { "notify": true }, "body": $ }. Instead of path, url takes a full address from an earlier answer.',
  ),
  {
    name: "contentType",
    label: "Content type of the body",
    type: "select",
    defaultValue: CONTENT_TYPES[0],
    options: CONTENT_TYPES.map((value) => ({
      value,
      label:
        value === FILE_CONTENT_TYPE
          ? "A file: the body is the file itself"
          : value === MULTIPART_CONTENT_TYPE
            ? `${value}: a form with files`
            : value,
    })),
    admin: {
      description:
        'A form takes an object. Text and XML need a body that is a text. For files, body is a file, or an object such as { "title": "Report", "file": file }; without variable parts, the file of the step before.',
    },
  },
];

/** The server is always fixed, so data can't send a credential elsewhere. */
function ValidateHttpUrl(value: unknown): true | string {
  if (typeof value !== "string" || !value) {
    return "This field is required.";
  }
  const refused = CheckUrlPolicy(value, serverEnv()) ?? FixedUrlProblem(value);
  if (refused) {
    return refused;
  }
  const { username, password, hash } = new URL(value);
  if (username || password) {
    return "No user name or password in the URL: use a credential.";
  }
  return hash ? "No # in the URL." : true;
}

/** A setting of the pages that only some types have. */
const pageField = (
  name: keyof PipelinePages,
  label: string,
  description: string,
  field: Record<string, unknown> = {},
): Field =>
  ({
    name,
    label,
    ...(field.type ? {} : { type: "text", maxLength: 200 }),
    ...field,
    admin: {
      description,
      condition: (_: unknown, pages: any) => HasPageField(pages, name),
    },
  }) as unknown as Field;

const pagesField: Field = {
  name: "pages",
  label: "All pages of a list",
  type: "group",
  fields: [
    {
      name: "type",
      label: "Next page",
      type: "select",
      options: [
        { label: "Link header (GitHub, GitLab)", value: "link" },
        { label: "Address in the answer (Microsoft)", value: "address" },
        {
          label: "Cursor from the answer (Jira, Azure DevOps)",
          value: "cursor",
        },
        { label: "Page number (Mzinga)", value: "page" },
        { label: "Offset: items to skip", value: "offset" },
      ] satisfies { label: string; value: PageType }[],
      admin: {
        description:
          "How the API says where the next page is. Empty: only one answer is read. With all pages, response.body is one list with the items of every page.",
      },
    },
    {
      name: "items",
      label: "Field with the list",
      type: "text",
      maxLength: 200,
      admin: {
        description:
          "E.g. docs, or data.issues for an inner field. Empty when the answer itself is the list.",
        condition: (_, pages) => Boolean(pages?.type),
      },
    },
    pageField(
      "next",
      "Field with the next address or cursor",
      "E.g. nextPageToken or @odata.nextLink. The last page doesn't have it.",
      {
        validate: (value: unknown, { siblingData }: any) =>
          ValidatePageNext(value, siblingData),
      },
    ),
    pageField(
      "nextHeader",
      "Header with the next cursor",
      "Instead of a field, e.g. x-ms-continuationtoken.",
      {
        validate: (value: unknown) =>
          value ? ValidateHeaderNameSyntax(value) : true,
      },
    ),
    pageField(
      "parameter",
      "Parameter",
      "Its name in the request, e.g. page, startAt or nextPageToken.",
      {
        validate: (value: unknown, { siblingData }: any) =>
          ValidatePageParameter(value, siblingData),
      },
    ),
    pageField(
      "parameterIn",
      "Send the parameter in",
      "The body must be a JSON object.",
      {
        type: "select",
        defaultValue: PAGE_PARAMETER_PLACES[0],
        options: [...PAGE_PARAMETER_PLACES],
      },
    ),
    pageField(
      "first",
      "First number",
      "Empty: 1 for a page number, 0 for an offset.",
      { type: "number", min: 0 },
    ),
    pageField(
      "more",
      "Field that is true while there are more pages",
      "Optional, e.g. hasNextPage. Without it, an empty page or a missing cursor is the end.",
    ),
    pageField(
      "last",
      "Field that is true on the last page",
      "Optional, e.g. isLast.",
    ),
    {
      name: "maxPages",
      label: "Most pages",
      type: "number",
      min: 1,
      max: MAX_PAGES,
      defaultValue: DEFAULT_MAX_PAGES,
      admin: {
        step: 1,
        description:
          "The run fails when there are more, so that no part of the list goes missing unseen.",
        condition: (_, pages) => Boolean(pages?.type),
      },
    },
  ],
};

/** An operation of a work tool: the same for a step and for a target. */
const connectorFields: Field[] = [
  {
    name: "system",
    type: "select",
    required: true,
    options: Object.entries(CONNECTORS).map(([value, { label }]) => ({
      label,
      value,
    })),
  },
  {
    name: "operation",
    type: "text",
    required: true,
    validate: ((value: unknown, { siblingData }: any) =>
      OperationOf({ system: siblingData?.system, operation: value })
        ? true
        : "Choose an operation.") as any,
    admin: { components: { Field: PipelineOperationField } },
  },
  {
    name: "url",
    label: "Address",
    type: "text",
    validate: ((value: unknown, { siblingData }: any) =>
      !value &&
      (ConnectorOf(siblingData)?.defaultUrl || siblingData?.credential)
        ? true
        : ValidateHttpUrl(value)) as any,
    admin: {
      description:
        "Leave it empty with a credential from the guided setup: that has the address.",
    },
  },
  credentialField("http", false, "How to sign in to the system."),
  {
    name: "values",
    type: "json",
    validate: ((value: unknown, { siblingData }: any) => {
      const problems = FindValueProblems({ ...siblingData, values: value });
      return problems.length ? problems.join(" ") : true;
    }) as any,
    admin: {
      description:
        'For each field of the operation a text, or { "jsonata": "…" }.',
      components: { Field: PipelineValuesField },
    },
  },
];

const onlyFor = (field: Field, ...tasks: FileTask[]): Field =>
  ({
    ...field,
    admin: { ...(field as any).admin, condition: fileTaskIs(...tasks) },
  }) as Field;

const FILE_LABELS: Record<string, string> = {
  csv: "CSV",
  xlsx: "Excel",
  json: "JSON",
  xml: "XML",
  parquet: "Parquet",
  txt: "Text",
  md: "Markdown",
  html: "HTML",
  text: "Text",
  base64: "Any file, as Base64",
};

/** What a step does with a file: each task has its own fields. */
const fileFields: Field[] = [
  {
    name: "task",
    label: "What to do",
    type: "select",
    required: true,
    defaultValue: "load",
    options: [
      { label: "Take a file from Mzinga", value: "load" },
      { label: "Create a file from the data", value: "create" },
      { label: "Read the content of a file", value: "read" },
      { label: "Save a file to Mzinga", value: "save" },
      { label: "Markdown to HTML", value: "markdown" },
      { label: "Put files in a zip file", value: "zip" },
      { label: "Take files out of a zip file", value: "unzip" },
    ] satisfies { label: string; value: FileTask }[],
    admin: {
      description:
        "The next step gets input, which is what this step got, and: file when one was taken, created or zipped (with document when it is from Mzinga); content when it was read; saved; html; or files. A file is { uri, name, type, size }. Files are deleted with the run.",
    },
  },
  onlyFor(
    {
      ...pipelineCollection(
        "A collection with files. The API client of the pipelines needs a role that may read or write them.",
      ),
      required: false,
      index: false,
      validate: ValidateFileCollection,
      custom: { adminOnly: ADMINISTRATION_COLLECTIONS, withFiles: true },
    },
    "load",
    "save",
  ),
  onlyFor(
    optionalJsonata(
      "document",
      "Document (JSONata)",
      "The ID of the document. To take a file, empty means data.doc.id: the document of the event. To save a file, empty means a new document; with an ID, that document gets the new file.",
    ),
    "load",
    "save",
  ),
  onlyFor(
    optionalJsonata(
      "file",
      "File (JSONata)",
      "Empty: file, from the step before. E.g. input.file for the one before that, or response.file for the answer of an API.",
    ),
    "read",
    "save",
    "unzip",
  ),
  onlyFor(
    optionalJsonata(
      "files",
      "Files (JSONata)",
      "Empty: files. E.g. [file, input.file], or results.file after a step for each item.",
    ),
    "zip",
  ),
  onlyFor(
    {
      name: "createFormat",
      label: "Format",
      type: "select",
      defaultValue: CREATE_FORMATS[0],
      options: CREATE_FORMATS.map((value) => ({
        value,
        label: FILE_LABELS[value],
      })),
      validate: neededWhen(
        (step) => step?.task === "create",
        "This field is required.",
      ) as any,
      admin: {
        description:
          "CSV, Excel, Parquet and XML need a list of objects: each one is a row, and its fields are the columns.",
      },
    },
    "create",
  ),
  onlyFor(
    {
      name: "readFormat",
      label: "Format",
      type: "select",
      defaultValue: READ_FORMATS[0],
      options: READ_FORMATS.map((value) => ({
        value,
        label: FILE_LABELS[value],
      })),
      validate: neededWhen(
        (step) => step?.task === "read",
        "This field is required.",
      ) as any,
      admin: {
        description:
          "CSV, Excel, Parquet and XML give a list, for example for a step for each item. The first row of a table has the names of the columns. At most 5 MB of content.",
      },
    },
    "read",
  ),
  onlyFor(
    optionalJsonata(
      "content",
      "Content (JSONata)",
      "Optional. What goes in, e.g. response.body.items. Empty: all that this step gets. Markdown must be a text, e.g. answer after an AI step.",
    ),
    "create",
    "markdown",
  ),
  onlyFor(
    optionalJsonata(
      "fileName",
      "File name (JSONata)",
      'E.g. "orders-" & $substring($now(), 0, 10). The end, such as .csv, is added. Empty: file.',
    ),
    "create",
    "zip",
  ),
  {
    name: "separator",
    type: "select",
    defaultValue: "comma",
    options: [
      { label: "Comma", value: "comma" },
      { label: "Semicolon", value: "semicolon" },
      { label: "Tab", value: "tab" },
      { label: "Vertical bar", value: "pipe" },
    ] satisfies { label: string; value: keyof typeof SEPARATORS }[],
    admin: {
      condition: (_, step) =>
        (step?.task === "create" && step.createFormat === "csv") ||
        (step?.task === "read" && step.readFormat === "csv"),
    },
  },
  {
    name: "encoding",
    type: "select",
    defaultValue: ENCODINGS[0],
    options: [
      { label: "UTF-8", value: "utf-8" },
      { label: "Windows-1252 (older Excel)", value: "windows-1252" },
    ] satisfies { label: string; value: (typeof ENCODINGS)[number] }[],
    admin: {
      condition: (_, step) =>
        step?.task === "read" &&
        ["csv", "text", "json"].includes(step.readFormat),
    },
  },
  {
    name: "sheet",
    type: "text",
    maxLength: 31,
    admin: {
      description: "Optional. The name of the sheet. Empty: the first one.",
      condition: (_, step) =>
        step?.task === "read" && step.readFormat === "xlsx",
    },
  },
  onlyFor(
    optionalJsonata(
      "data",
      "Other fields (JSONata)",
      'Optional. The fields of the document, e.g. { "title": "Report", "isPrivate": true }. Empty: only title, with the name of the file.',
    ),
    "save",
  ),
];

const actionSteps: Block[] = [
  {
    slug: "jsonata",
    interfaceName: "PipelineTransformStep",
    labels: { singular: "Transformation", plural: "Transformations" },
    fields: [
      { name: "name", type: "text", required: true, maxLength: 120 },
      stepCondition,
      {
        name: "expression",
        label: "JSONata",
        type: "code",
        required: true,
        validate: ValidateJsonata as any,
        admin: { components: { Field: JsonataField } },
      },
    ],
  },
  {
    slug: "http",
    interfaceName: "PipelineHttpStep",
    labels: { singular: "API call", plural: "API calls" },
    fields: [
      { name: "name", type: "text", required: true, maxLength: 120 },
      stepCondition,
      ...requestFields(STEP_HTTP_METHODS),
      {
        name: "responseFormat",
        type: "select",
        required: true,
        defaultValue: "json",
        options: [...RESPONSE_FORMATS],
        admin: {
          description:
            "The next step gets { input, response: { status, headers, body } }: what this step got, and the answer. Header names are in lower case. As a file, the answer is response.file instead of body.",
        },
      },
      {
        name: "acceptStatuses",
        type: "number",
        hasMany: true,
        validate: ValidateAcceptStatuses as any,
        admin: {
          description:
            "Statuses from 400 to 499 that don't stop the run, e.g. 404 when there may be no match.",
        },
      },
      pagesField,
    ],
  },
  {
    slug: "connector",
    interfaceName: "PipelineConnectorStep",
    labels: { singular: "Work tool", plural: "Work tools" },
    fields: [
      { name: "name", type: "text", required: true, maxLength: 120 },
      stepCondition,
      ...connectorFields,
      {
        name: "acceptStatuses",
        type: "number",
        hasMany: true,
        validate: ValidateAcceptStatuses as any,
        admin: {
          description:
            "Statuses from 400 to 499 that don't stop the run, e.g. 404 when there may be no match. The next step gets { input, response: { status, headers, body } }.",
        },
      },
    ],
  },
  {
    slug: "ai",
    interfaceName: "PipelineAiStep",
    labels: { singular: "AI", plural: "AI" },
    fields: [
      { name: "name", type: "text", required: true, maxLength: 120 },
      stepCondition,
      {
        name: "task",
        label: "What to do",
        type: "select",
        required: true,
        defaultValue: AI_TASKS[0],
        options: [
          { label: "Ask: text in, text out", value: "ask" },
          { label: "Classify: choose one of some classes", value: "classify" },
          { label: "Extract: fields from a text", value: "extract" },
        ] satisfies { label: string; value: AiTask }[],
        admin: {
          description:
            "The next step gets { input, answer, model, tokens }: what this step got, and the answer as a text, a class or an object with the fields.",
        },
      },
      credentialField(
        "ai",
        true,
        "The provider. The text is sent there. For Amazon Bedrock and Google Vertex AI, a credential of that cloud with models.",
      ),
      {
        name: "model",
        type: "text",
        maxLength: 200,
        admin: {
          description:
            "One of the credential's models. Empty: the first of them.",
        },
      },
      {
        name: "instructions",
        type: "textarea",
        maxLength: MAX_EXPRESSION_LENGTH,
        validate: ((value: unknown, { siblingData }: any) =>
          siblingData?.task !== "ask" || String(value ?? "").trim()
            ? true
            : "Say what the AI has to do.") as any,
        admin: {
          description:
            "In plain words, e.g. Summarise this request in two sentences, in Italian.",
        },
      },
      optionalJsonata(
        "input",
        "Text (JSONata)",
        "Optional. What the AI works on, e.g. data.doc.description. Empty: all that this step gets. Send only what the AI needs.",
      ),
      {
        name: "classes",
        type: "text",
        hasMany: true,
        validate: ((value: unknown, { siblingData }: any) =>
          siblingData?.task === "classify"
            ? ValidateAiClasses(value)
            : true) as any,
        admin: {
          description: "The run fails when the AI answers with anything else.",
          condition: (_, siblingData) => siblingData?.task === "classify",
        },
      },
      {
        name: "fields",
        type: "array",
        maxRows: MAX_AI_CHOICES,
        validate: ((value: unknown, { siblingData }: any) =>
          siblingData?.task !== "extract" ||
          (Array.isArray(value) ? value.length : Number(value) || 0) > 0
            ? true
            : "Add at least one field.") as any,
        admin: {
          description:
            "The answer has a text for each field, or null when the AI didn't find it.",
          condition: (_, siblingData) => siblingData?.task === "extract",
        },
        fields: [
          {
            type: "row",
            fields: [
              {
                name: "name",
                type: "text",
                required: true,
                validate: ValidateAiFieldName as any,
              },
              {
                name: "description",
                type: "text",
                maxLength: 300,
                admin: { description: "E.g. the due date, as YYYY-MM-DD." },
              },
            ],
          },
        ],
      },
      {
        name: "maxTokens",
        label: "Longest answer (tokens)",
        type: "number",
        min: 1,
        max: MAX_AI_TOKENS,
        defaultValue: DEFAULT_AI_TOKENS,
        admin: {
          step: 1,
          description:
            "A token is about four letters. The run fails when the answer is cut off.",
        },
      },
    ],
  },
  {
    slug: "file",
    interfaceName: "PipelineFileStep",
    labels: { singular: "File", plural: "Files" },
    fields: [
      { name: "name", type: "text", required: true, maxLength: 120 },
      stepCondition,
      ...fileFields,
    ],
  },
  {
    slug: "storage",
    interfaceName: "PipelineStorageStep",
    labels: { singular: "Cloud storage", plural: "Cloud storage" },
    fields: [
      { name: "name", type: "text", required: true, maxLength: 120 },
      stepCondition,
      {
        name: "task",
        label: "What to do",
        type: "select",
        required: true,
        defaultValue: "read",
        options: [
          { label: "List files", value: "list" },
          { label: "Read a file", value: "read" },
          { label: "Write a file", value: "write" },
          { label: "Delete a file", value: "delete" },
        ] satisfies { label: string; value: StorageTask }[],
        admin: {
          description:
            "The next step gets input, which is what this step got, and: found, a list of { name, size, modified }; file; stored; or deleted.",
        },
      },
      credentialField(
        "storage",
        true,
        "Of Amazon S3, Google Cloud, Azure or Alibaba Cloud: it says which one is used.",
      ),
      {
        name: "bucket",
        label: "Bucket or container",
        type: "text",
        required: true,
        validate: ValidateBucket as any,
        admin: { description: "One that the credential allows." },
      },
      {
        ...optionalJsonata(
          "prefix",
          "Names start with (JSONata)",
          'Optional. E.g. "invoices/2026/". Empty: every file. The step fails when there are more than 1,000.',
        ),
        admin: {
          description:
            'Optional. E.g. "invoices/2026/". Empty: every file. The step fails when there are more than 1,000.',
          components: { Field: JsonataField },
          condition: (_, step) => step?.task === "list",
        },
      } as Field,
      {
        ...optionalJsonata("file", "File (JSONata)", ""),
        admin: {
          description: "Empty: file, from the step before.",
          components: { Field: JsonataField },
          condition: (_, step) => step?.task === "write",
        },
      } as Field,
      {
        ...optionalJsonata("key", "Name in the storage (JSONata)", ""),
        admin: {
          description:
            'With its folders, e.g. "reports/" & file.name. Empty: to write, the name of the file; otherwise name, as in each item of found. Writing replaces a file with the same name.',
          components: { Field: JsonataField },
          condition: (_, step) => step?.task !== "list",
        },
      } as Field,
    ],
  },
  {
    slug: "lake",
    interfaceName: "PipelineLakeStep",
    labels: { singular: "Data lake", plural: "Data lakes" },
    fields: [
      { name: "name", type: "text", required: true, maxLength: 120 },
      stepCondition,
      {
        name: "task",
        label: "What to do",
        type: "select",
        required: true,
        defaultValue: "query",
        options: [
          { label: "Run a query", value: "query" },
          { label: "Load rows into a table", value: "load" },
        ] satisfies { label: string; value: LakeTask }[],
        admin: {
          description:
            "The next step gets input, which is what this step got, and: rows; file; changed; or loaded.",
        },
      },
      credentialField(
        "lake",
        true,
        "Of Google Cloud (BigQuery), AWS (Athena), Alibaba Cloud (MaxCompute), Databricks, Microsoft Fabric or Trino: it says which one is used.",
      ),
      {
        name: "database",
        label: "Dataset, database, schema or project",
        type: "text",
        required: true,
        validate: ValidateDatabase as any,
        admin: {
          description:
            "One that the credential allows. Tables without another name in front are read here; in Fabric, write the schema in front. In Databricks and Trino with the catalog: main.sales.",
        },
      },
      {
        name: "sql",
        label: "SQL",
        type: "code",
        validate: ((value: unknown, { siblingData }: any) =>
          siblingData?.task !== "query" ||
          (typeof value === "string" && value.trim())
            ? true
            : "This field is required.") as any,
        admin: {
          language: "sql",
          description:
            "One statement. Write :name where a value goes, never the value itself: SELECT * FROM orders WHERE country = :country AND id IN :ids. The credential says whether it may change data.",
          condition: (_, step) => step?.task === "query",
        },
      },
      {
        ...optionalJsonata("values", "Values (JSONata)", ""),
        admin: {
          description:
            'An object with a value for each :name, e.g. { "country": data.doc.country, "ids": rows.id }. A list becomes (1, 2, 3). Empty: all that this step gets.',
          components: { Field: JsonataField },
          condition: (_, step) => step?.task === "query",
        },
      } as Field,
      {
        name: "result",
        label: "Rows go on as",
        type: "select",
        defaultValue: "rows",
        options: [
          { label: "A list, at most 1,000 rows", value: "rows" },
          { label: "A CSV file", value: "csv" },
          { label: "A file with one JSON object for each line", value: "json" },
        ] satisfies { label: string; value: (typeof LAKE_RESULTS)[number] }[],
        admin: {
          description:
            "Between two data lakes, use JSON: it goes by the names of the columns, whose order in a CSV file can change.",
          condition: (_, step) => step?.task === "query",
        },
      },
      {
        name: "table",
        type: "text",
        validate: ((value: unknown, { siblingData }: any) =>
          siblingData?.task === "load" ? ValidateTable(value) : true) as any,
        admin: {
          description: "It must be there already.",
          condition: (_, step) => step?.task === "load",
        },
      },
      {
        name: "source",
        label: "Load",
        type: "select",
        defaultValue: "rows",
        options: [
          { label: "A list", value: "rows" },
          { label: "A file (only BigQuery)", value: "file" },
        ],
        admin: { condition: (_, step) => step?.task === "load" },
      },
      {
        ...optionalJsonata("rows", "Rows (JSONata)", ""),
        admin: {
          description:
            "A list of objects: the names of the columns, with their values. Empty: all that this step gets. At most 1,000, except in BigQuery.",
          components: { Field: JsonataField },
          condition: (_, step) =>
            step?.task === "load" && step?.source !== "file",
        },
      } as Field,
      {
        ...optionalJsonata("file", "File (JSONata)", ""),
        admin: {
          description: "Empty: file, from the step before.",
          components: { Field: JsonataField },
          condition: (_, step) =>
            step?.task === "load" && step?.source === "file",
        },
      } as Field,
      {
        name: "fileFormat",
        type: "select",
        defaultValue: "csv",
        options: [
          { label: "CSV, with the names in the first line", value: "csv" },
          { label: "One JSON object for each line", value: "json" },
          { label: "Parquet", value: "parquet" },
        ] satisfies {
          label: string;
          value: (typeof LAKE_FILE_FORMATS)[number];
        }[],
        admin: {
          condition: (_, step) =>
            step?.task === "load" && step?.source === "file",
        },
      },
      {
        name: "replace",
        label: "Replace the rows that are there",
        type: "checkbox",
        defaultValue: false,
        admin: {
          description: "Only BigQuery. Off: the rows are added.",
          condition: (_, step) => step?.task === "load",
        },
      },
    ],
  },
];

const translateStep: Block = {
  slug: "translate",
  interfaceName: "PipelineTranslateStep",
  labels: { singular: "Translation", plural: "Translations" },
  fields: [
    { name: "name", type: "text", required: true, maxLength: 120 },
    stepCondition,
    pipelineCollection(
      "The collection of the document. The API client of the pipelines needs a role that may change it. The next step gets { input, translations }: for each language, the fields that were written, and the ones that were left with the reason.",
    ),
    optionalJsonata(
      "document",
      "Document (JSONata)",
      "The ID of the document. Empty: data.doc.id, the document of the event.",
    ),
    {
      name: "from",
      label: "From",
      type: "text",
      required: true,
      validate: ((value: unknown, { config }: any) =>
        value
          ? ValidateLanguages([value], config?.localization?.localeCodes)
          : "Choose a language.") as any,
      admin: {
        components: { Field: PipelineLanguagesField },
        description:
          "With an event, choose the same language in the trigger, so that only changes of these texts start the pipeline.",
      },
    },
    {
      name: "to",
      label: "To",
      type: "text",
      hasMany: true,
      required: true,
      validate: ((value: unknown, { config, siblingData }: any) =>
        ValidateTargetLanguages(
          value,
          siblingData?.from,
          config?.localization?.localeCodes,
        )) as any,
      admin: { components: { Field: PipelineLanguagesField } },
    },
    credentialField(
      "translate",
      true,
      "DeepL, or a provider for AI steps. The texts are sent there.",
    ),
    {
      name: "fields",
      type: "text",
      hasMany: true,
      validate: ValidateFieldNames as any,
      admin: {
        description:
          "Optional. Only these fields, e.g. title, summary, body. Empty: every text that has languages. Addresses, code and choices are never translated.",
      },
    },
    {
      name: "saveAs",
      label: "Save as",
      type: "select",
      defaultValue: "draft",
      options: [
        { label: "Draft, for a person to publish", value: "draft" },
        { label: "Published", value: "publish" },
        {
          label: "As it is now: published stays published, a draft a draft",
          value: "keep",
        },
      ] satisfies { label: string; value: (typeof SAVE_AS)[number] }[],
      admin: {
        description:
          "For collections with drafts. Stories publish each language on its own. In other collections a draft has all languages: publishing it, here or by hand, publishes every change that it has.",
      },
    },
    {
      name: "replaceCorrections",
      label: "Replace corrections too",
      type: "checkbox",
      defaultValue: false,
      admin: {
        description:
          "Off: a text that a person wrote or corrected in the other language stays, also when the original changes.",
      },
    },
    {
      type: "collapsible",
      label: "Style",
      admin: { initCollapsed: true },
      fields: [
        {
          name: "formality",
          type: "select",
          defaultValue: "default",
          options: [
            { label: "As DeepL chooses", value: "default" },
            { label: "Formal", value: "more" },
            { label: "Informal", value: "less" },
          ] satisfies { label: string; value: Formality }[],
          admin: {
            description: "Only DeepL, in the languages where it is possible.",
          },
        },
        {
          name: "glossary",
          label: "Glossary ID",
          type: "text",
          validate: ValidateGlossary as any,
          admin: {
            description:
              "Only DeepL. Optional: names and words with a fixed translation.",
          },
        },
        {
          name: "model",
          type: "text",
          maxLength: 200,
          admin: {
            description:
              "Only AI. One of the credential's models. Empty: the first of them.",
          },
        },
        {
          name: "instructions",
          type: "textarea",
          maxLength: 5000,
          admin: {
            description:
              "Only AI. Optional, e.g. Use a friendly tone. Don't translate Mzinga.",
          },
        },
      ],
    },
  ],
};

const steps: Block[] = [
  ...actionSteps,
  translateStep,
  {
    slug: "forEach",
    interfaceName: "PipelineForEachStep",
    labels: { singular: "For each item", plural: "For each item" },
    fields: [
      { name: "name", type: "text", required: true, maxLength: 120 },
      stepCondition,
      optionalJsonata(
        "items",
        "List (JSONata)",
        `Optional. Returns the list, at most ${MAX_ITEMS} items, e.g. response.body.issues. Without it: all that this step gets.`,
      ),
      {
        name: "steps",
        type: "blocks",
        required: true,
        minRows: 1,
        maxRows: MAX_ITEM_STEPS,
        blocks: actionSteps,
        admin: {
          initCollapsed: true,
          description:
            "Run for each item, some items at the same time. The first gets the item.",
        },
      },
      {
        name: "onItemError",
        label: "When an item fails",
        type: "select",
        required: true,
        defaultValue: ITEM_ERROR_CHOICES[0],
        options: [
          { label: "Stop the run", value: "stop" },
          { label: "Go on with the other items", value: "continue" },
        ] satisfies {
          label: string;
          value: (typeof ITEM_ERROR_CHOICES)[number];
        }[],
        admin: {
          description:
            "The next step gets { input, results, failed }: what this step got, the result of each item in the order of the list, and the items that failed.",
        },
      },
      {
        name: "atOnce",
        label: "Items at the same time",
        type: "number",
        min: 1,
        max: MAX_ITEMS_AT_ONCE,
        defaultValue: MAX_ITEMS_AT_ONCE,
        admin: {
          step: 1,
          description: "Fewer for a server that limits its calls.",
        },
      },
      {
        name: "pauseSeconds",
        label: "Pause after each item (seconds)",
        type: "number",
        min: 0,
        max: MAX_PAUSE_SECONDS,
        defaultValue: 0,
        admin: { step: 1 },
      },
    ],
  },
];

const publications: Block[] = (
  [
    {
      slug: "mzinga",
      interfaceName: "PipelineToMzinga",
      labels: { singular: "Mzinga collection", plural: "Mzinga collections" },
      fields: [
        {
          ...pipelineCollection(
            "The result is one record or a list. Each one needs the field that finds it: the collection's external ID field, or id.",
          ),
          validate: ValidateTargetCollection,
        },
        {
          name: "findBy",
          label: "Find the record by",
          type: "select",
          defaultValue: "externalId",
          options: [
            {
              label: "External ID: changes the record, or creates it",
              value: "externalId",
            },
            { label: "Mzinga ID: only changes it", value: "id" },
          ] satisfies {
            label: string;
            value: (typeof RECORD_KEYS)[number];
          }[],
        },
        {
          name: "language",
          type: "text",
          validate: ((value: unknown, { config }: any) =>
            ValidateLanguages(
              value ? [value] : [],
              config?.localization?.localeCodes,
            )) as any,
          admin: {
            components: { Field: PipelineLanguagesField },
            description:
              "The language to write. Only the fields in the result change, and the other languages stay. Empty: the default language.",
          },
        },
        {
          name: "saveAs",
          label: "Save as",
          type: "select",
          defaultValue: "keep",
          options: [
            {
              label: "As it is now: published stays published, a draft a draft",
              value: "keep",
            },
            { label: "Draft", value: "draft" },
            { label: "Published", value: "publish" },
          ] satisfies { label: string; value: (typeof SAVE_AS)[number] }[],
          admin: {
            condition: (_, siblingData) => siblingData?.findBy === "id",
            description:
              "For collections with drafts. Stories publish each language on its own. In other collections a draft has all languages: publishing it, here or by hand, publishes every change that it has.",
          },
        },
      ],
    },
    {
      slug: "http",
      interfaceName: "PipelineToHttp",
      labels: { singular: "HTTP request", plural: "HTTP requests" },
      fields: requestFields(HTTP_METHODS),
    },
    {
      slug: "connector",
      interfaceName: "PipelineToWorkTool",
      labels: { singular: "Work tool", plural: "Work tools" },
      fields: connectorFields,
    },
    {
      slug: "amqp",
      interfaceName: "PipelineToAmqp",
      labels: { singular: "AMQP message", plural: "AMQP messages" },
      fields: [
        {
          name: "exchange",
          type: "text",
          validate: ((value: unknown) => ValidateAmqpName(value, false)) as any,
          admin: { description: "Empty: the default exchange." },
        },
        {
          name: "routingKey",
          type: "text",
          validate: ((value: unknown, { siblingData }: any) =>
            ValidateAmqpName(
              value,
              !siblingData?.exchange && !siblingData?.message,
            )) as any,
          admin: {
            description: "With the default exchange: the name of the queue.",
          },
        },
        messageField("Optional. Returns routingKey and body."),
        credentialField("amqp", true),
      ],
    },
    {
      slug: "kafka",
      interfaceName: "PipelineToKafka",
      labels: { singular: "Kafka message", plural: "Kafka messages" },
      fields: [
        {
          name: "topic",
          type: "text",
          required: true,
          validate: ValidateTopic as any,
        },
        messageField("Optional. Returns key and body."),
        credentialField("kafka", true),
      ],
    },
    {
      slug: "email",
      interfaceName: "PipelineToEmail",
      labels: { singular: "Email", plural: "Emails" },
      fields: [
        {
          name: "to",
          type: "text",
          hasMany: true,
          required: true,
          validate: ((value: unknown) =>
            ValidateRecipients(value, true)) as any,
        },
        {
          name: "subject",
          type: "text",
          maxLength: 200,
          validate: ((value: unknown, { siblingData }: any) =>
            value || siblingData?.message
              ? typeof value === "string" && value.length > 200
                ? "Use at most 200 characters."
                : true
              : "A subject is required.") as any,
        },
        {
          name: "format",
          type: "select",
          defaultValue: EMAIL_FORMATS[0],
          options: [
            { label: "Text", value: "text" },
            { label: "HTML", value: "html" },
          ] satisfies {
            label: string;
            value: (typeof EMAIL_FORMATS)[number];
          }[],
          admin: {
            description:
              "HTML: the body is sent as it is, tags in the data included.",
          },
        },
        messageField("Optional. Returns subject and body."),
        optionalJsonata(
          "attachments",
          "Attachments (JSONata)",
          "Optional. Returns a file or a list of files, e.g. file.",
        ),
        credentialField("smtp", true, "The mail server."),
      ],
    },
  ] satisfies Block[]
).map((block) => ({
  ...block,
  fields: [targetCondition, ...block.fields],
}));

/**
 * Pipelines (KI1). `admin` and `pipelines-admin` work with all of them, custom
 * roles with the `pipelines` capability with the ones they own (K10, K11).
 * Registered only when `KESTRA_ENABLED` is on.
 */
const Pipelines: CollectionConfig = {
  slug: PIPELINES_SLUG,
  labels: { singular: "Pipeline", plural: "Pipelines" },
  admin: {
    components: { BeforeListTable: [HelpInList("pipelines")] },
    useAsTitle: "name",
    defaultColumns: ["name", "activation", "owner", "updatedAt"],
    group: "Pipelines",
    description:
      "What starts a run, how the data is transformed and where the result goes.",
  },
  access: {
    create: access.GetCanUsePipelines,
    read: access.GetIsPipelinesAdminOrOwnerAccess,
    update: access.GetIsPipelinesAdminOrOwnerAccess,
    delete: access.GetIsPipelinesAdminOrOwnerAccess,
    // By today's owner, not by the one stored in each version.
    readVersions: (args) => {
      const result = access.GetIsPipelinesAdminOrOwnerAccess(args as any);
      return typeof result === "boolean"
        ? result
        : { "parent.owner": result.owner };
    },
  },
  versions: { maxPerDoc: 50 },
  hooks: {
    beforeValidate: [CheckDefinition],
    beforeChange: [SetOwner, CheckCredentials],
    afterChange: [KeepStateOnRestore],
    afterRead: [AddActivation],
  },
  fields: [
    HelpField("pipelines"),
    { name: "name", type: "text", required: true, maxLength: 120 },
    { name: "description", type: "textarea", maxLength: 2000 },
    {
      name: "enabled",
      type: "checkbox",
      defaultValue: false,
      admin: {
        position: "sidebar",
        description: "A disabled pipeline doesn't start.",
      },
    },
    {
      name: "activation",
      label: "State in Kestra",
      type: "json",
      access: { create: () => false, update: () => false },
      admin: {
        position: "sidebar",
        readOnly: true,
        components: {
          Field: PipelineActivationField,
          Cell: PipelineActivationCell,
        },
      },
    },
    {
      name: "owner",
      type: "relationship",
      relationTo: Slugs.Users,
      maxDepth: 0,
      index: true,
      access: {
        create: access.GetIsPipelinesAdmin as any,
        update: access.GetIsPipelinesAdmin as any,
      },
      admin: {
        position: "sidebar",
        description:
          "Users with a custom role see and change only the pipelines they own.",
      },
    },
    {
      name: "trigger",
      type: "group",
      fields: [
        {
          name: "type",
          type: "select",
          required: true,
          defaultValue: "event",
          options: [
            { label: "Mzinga event", value: "event" },
            { label: "Schedule", value: "schedule" },
            { label: "AMQP queue", value: "amqp" },
            { label: "Kafka topic", value: "kafka" },
          ] satisfies {
            label: string;
            value: (typeof TRIGGER_TYPES)[number];
          }[],
        },
        {
          ...triggerCollection,
          required: false,
          validate: forTrigger(["event"], triggerCollection.validate),
          admin: { ...triggerCollection.admin, condition: triggerIs("event") },
        },
        {
          name: "operations",
          type: "select",
          hasMany: true,
          options: [...EVENT_OPERATIONS],
          defaultValue: ["create", "update"],
          validate: forTrigger(["event"], (value) => {
            const list = (value as string[]) || [];
            return list.length &&
              list.every((v) =>
                (EVENT_OPERATIONS as readonly string[]).includes(v),
              )
              ? true
              : `Choose at least one of: ${EVENT_OPERATIONS.join(", ")}.`;
          }) as any,
          admin: { condition: triggerIs("event") },
        },
        {
          name: "languages",
          type: "text",
          hasMany: true,
          validate: forTrigger(["event"], (value, { config }) =>
            ValidateLanguages(value, config?.localization?.localeCodes),
          ) as any,
          admin: {
            condition: triggerIs("event"),
            components: { Field: PipelineLanguagesField },
            description:
              "Starts only when one of these languages is saved. Empty: any language. Deleting a record always counts.",
          },
        },
        {
          name: "ownChanges",
          label: "Also start on its own changes",
          type: "checkbox",
          defaultValue: false,
          admin: {
            condition: triggerIs("event"),
            description:
              "Normally a pipeline isn't started by what it writes itself. Other pipelines are.",
          },
        },
        {
          name: "schedule",
          label: "Schedule (cron)",
          type: "text",
          // An invalid time zone is reported on its own field.
          validate: forTrigger(["schedule"], (value, { siblingData }) =>
            ValidateSchedule(
              value,
              ValidateTimezone(siblingData?.timezone) === true
                ? siblingData?.timezone
                : DEFAULT_TIMEZONE,
            ),
          ) as any,
          admin: {
            condition: triggerIs("schedule"),
            description:
              "Five fields: minute hour day-of-month month day-of-week, e.g. 0 2 * * * for 02:00 every day.",
          },
        },
        {
          name: "timezone",
          label: "Time zone",
          type: "text",
          validate: forTrigger(["schedule"], ValidateTimezone) as any,
          admin: {
            condition: triggerIs("schedule"),
            description: "IANA name, e.g. Europe/Rome. Default UTC.",
          },
        },
        {
          name: "queue",
          type: "text",
          validate: forTrigger(["amqp"], (value) =>
            ValidateAmqpName(value, true),
          ) as any,
          admin: { condition: triggerIs("amqp") },
        },
        {
          name: "topic",
          type: "text",
          validate: forTrigger(["kafka"], ValidateTopic) as any,
          admin: { condition: triggerIs("kafka") },
        },
        credentialField("trigger", true, undefined, {
          validate: forTrigger(["amqp", "kafka"], (value) =>
            ValidateCredentialName(value, true),
          ) as any,
          admin: { condition: triggerIs("amqp", "kafka") },
        }),
        {
          name: "condition",
          label: "Only when (JSONata)",
          type: "code",
          validate: ((value: unknown) =>
            value ? ValidateJsonata(value) : true) as any,
          admin: {
            components: { Field: JsonataField },
            description:
              'Optional. The run continues only when this is true, e.g. data.doc.status = "active".',
          },
        },
      ],
    },
    {
      name: "inputHelp",
      type: "ui",
      admin: { components: { Field: PipelineInputHelpField } },
    },
    {
      name: "steps",
      type: "blocks",
      maxRows: MAX_STEPS,
      blocks: steps,
      admin: {
        initCollapsed: true,
        description:
          "Each step gets the result of the one before; the first gets the event or message.",
      },
    },
    {
      name: "publications",
      type: "blocks",
      maxRows: MAX_PUBLICATIONS,
      blocks: publications,
      validate: ((value: unknown, { data }: any) =>
        ValidatePublications(value, data?.steps)) as any,
      admin: {
        initCollapsed: true,
        description:
          "Where the result of the last step goes. Not needed when a step calls an API.",
      },
    },
    {
      name: "onError",
      label: "When a run fails",
      type: "group",
      fields: [
        {
          name: "emails",
          label: "Notify",
          type: "text",
          hasMany: true,
          validate: ((value: unknown) =>
            ValidateRecipients(value, false)) as any,
        },
        credentialField(
          "smtp",
          false,
          "The mail server. Needed when someone is notified.",
          {
            validate: ((value: unknown, { siblingData }: any) =>
              ValidateCredentialName(
                value,
                Boolean(siblingData?.emails?.length),
              )) as any,
          },
        ),
      ],
    },
    {
      name: "runs",
      type: "ui",
      admin: { components: { Field: PipelineRunsField } },
    },
  ],
};

export default Pipelines;
