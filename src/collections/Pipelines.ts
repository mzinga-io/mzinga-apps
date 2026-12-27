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
import PipelineOperationField from "../components/fields/PipelineOperationField";
import PipelineValuesField from "../components/fields/PipelineValuesField";
import { CheckUrlPolicy } from "../events/subscriptions/SubscriptionModel";
import {
  CollectionSlugField,
  ValidateCollectionSlug,
} from "../fields/CollectionSlugField";
import { GetIngestionSettings } from "../ingestion/IngestionSettings";
import { PIPELINE_CREDENTIALS_SLUG } from "../pipelines/CredentialModel";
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
  AI_TASKS,
  AiTask,
  CleanTrigger,
  CONTENT_TYPES,
  DEFAULT_AI_TOKENS,
  DEFAULT_MAX_PAGES,
  EMAIL_FORMATS,
  EVENT_OPERATIONS,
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
  PAGE_PARAMETER_PLACES,
  PageType,
  PipelinePages,
  RESPONSE_FORMATS,
  STEP_HTTP_METHODS,
  ValidateAcceptStatuses,
  ValidateAiClasses,
  ValidateAiFieldName,
  PIPELINES_SLUG,
  TRIGGER_TYPES,
  ValidateAmqpName,
  ValidateCredentialName,
  ValidateHeaderName,
  ValidateHeaderNameSyntax,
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

export const UsesAdministrationCollection = (pipeline: any): boolean =>
  [pipeline?.trigger, ...(pipeline?.publications || [])].some((part) =>
    ADMINISTRATION_COLLECTIONS.includes(part?.collectionSlug),
  );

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
  const problems = await CredentialProblems(doc, previousDoc, req);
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
  if (valid !== true || !args?.payload?.collections) {
    return valid;
  }
  const settings = GetIngestionSettings(
    args.payload.collections[value as string].config,
  );
  return settings && !("error" in settings)
    ? true
    : `"${value}" can't be written to by external ID: set custom.externalIdField in its definition.`;
};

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
  kind: "http" | "amqp" | "kafka" | "smtp" | "ai" | "trigger",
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
    options: [...CONTENT_TYPES],
    admin: {
      description:
        "A form takes an object. Text and XML need a body that is a text.",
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
      !value && ConnectorOf(siblingData)?.defaultUrl
        ? true
        : ValidateHttpUrl(value)) as any,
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
            "The next step gets { input, response: { status, headers, body } }: what this step got, and the answer. Header names are in lower case.",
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
      credentialField("ai", true, "The provider. The text is sent there."),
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
];

const steps: Block[] = [
  ...actionSteps,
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
            "Creates or updates records by external ID. The result is one record or a list; each one needs the collection's external ID field.",
          ),
          validate: ValidateTargetCollection,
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
  ],
};

export default Pipelines;
