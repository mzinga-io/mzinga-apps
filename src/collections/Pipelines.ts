import httpStatus from "http-status";
import APIError from "mzinga/dist/errors/APIError";
import ValidationError from "mzinga/dist/errors/ValidationError";
import type {
  Block,
  CollectionAfterChangeHook,
  CollectionBeforeChangeHook,
  CollectionBeforeValidateHook,
  CollectionConfig,
  Field,
} from "mzinga/types";
import { CheckUrlPolicy } from "../events/subscriptions/SubscriptionModel";
import {
  CollectionSlugField,
  ValidateCollectionSlug,
} from "../fields/CollectionSlugField";
import { GetIngestionSettings } from "../ingestion/IngestionSettings";
import {
  CleanTrigger,
  EVENT_OPERATIONS,
  FindKestraExpressions,
  HTTP_METHODS,
  MAX_PUBLICATIONS,
  MAX_STEPS,
  PIPELINES_SLUG,
  TRIGGER_TYPES,
  ValidateAmqpName,
  ValidateCredentialName,
  ValidateHeaderName,
  ValidateHeaderValue,
  ValidateJsonata,
  ValidateRecipients,
  ValidateTopic,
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
];

// Collection configs are also bundled in the admin UI, where process may be undefined.
const serverEnv = (): Record<string, unknown> =>
  typeof process !== "undefined" ? process.env || {} : {};

const idOf = (value: any): unknown =>
  value && typeof value === "object" && "id" in value ? value.id : value;

/** Refuses Kestra expressions in every text of the definition (K17). */
export const CheckDefinition: CollectionBeforeValidateHook = ({ data }) => {
  if (!data) {
    return data;
  }
  const problems = FindKestraExpressions(data);
  if (problems.length) {
    throw new ValidationError(problems);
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

const credentialField = (required: boolean, description: string): Field => ({
  name: "credential",
  type: "text",
  validate: ((value: unknown) =>
    ValidateCredentialName(value, required)) as any,
  admin: { description },
});

const pipelineCollection = (description?: string): any => ({
  ...CollectionSlugField({ description }),
  validate: ValidatePipelineCollection,
  custom: { adminOnly: ADMINISTRATION_COLLECTIONS },
});

const triggerCollection = pipelineCollection();

const publications: Block[] = [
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
    fields: [
      {
        name: "url",
        type: "text",
        required: true,
        validate: (value: unknown) => {
          if (typeof value !== "string" || !value) {
            return "This field is required.";
          }
          const refused = CheckUrlPolicy(value, serverEnv());
          if (refused) {
            return refused;
          }
          const { username, password } = new URL(value);
          return username || password
            ? "No user name or password in the URL: use a credential."
            : true;
        },
      },
      {
        name: "method",
        type: "select",
        required: true,
        defaultValue: "POST",
        options: [...HTTP_METHODS],
      },
      {
        name: "headers",
        type: "array",
        maxRows: 20,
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
      credentialField(false, "Optional. Sent with the request."),
    ],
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
          ValidateAmqpName(value, !siblingData?.exchange)) as any,
        admin: {
          description: "With the default exchange: the name of the queue.",
        },
      },
      credentialField(true, "Name of the credential with the connection."),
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
      credentialField(true, "Name of the credential with the connection."),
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
        validate: ((value: unknown) => ValidateRecipients(value, true)) as any,
      },
      { name: "subject", type: "text", required: true, maxLength: 200 },
      credentialField(true, "Name of the credential with the mail server."),
    ],
  },
];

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
    defaultColumns: ["name", "enabled", "trigger.type", "owner", "updatedAt"],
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
    beforeChange: [SetOwner],
    afterChange: [KeepStateOnRestore],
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
        {
          name: "credential",
          type: "text",
          validate: forTrigger(["amqp", "kafka"], (value) =>
            ValidateCredentialName(value, true),
          ) as any,
          admin: {
            condition: triggerIs("amqp", "kafka"),
            description: "Name of the credential with the connection.",
          },
        },
        {
          name: "condition",
          label: "Only when (JSONata)",
          type: "code",
          validate: ((value: unknown) =>
            value ? ValidateJsonata(value) : true) as any,
          admin: {
            description:
              'Optional. The run continues only when this is true, e.g. data.doc.status = "active".',
          },
        },
      ],
    },
    {
      name: "steps",
      type: "array",
      maxRows: MAX_STEPS,
      admin: {
        description:
          "Each step gets the result of the one before; the first gets the event or message.",
      },
      fields: [
        { name: "name", type: "text", required: true, maxLength: 120 },
        {
          name: "expression",
          label: "JSONata",
          type: "code",
          required: true,
          validate: ValidateJsonata as any,
        },
      ],
    },
    {
      name: "publications",
      type: "blocks",
      required: true,
      minRows: 1,
      maxRows: MAX_PUBLICATIONS,
      blocks: publications,
      admin: { description: "Where the result of the last step goes." },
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
        {
          name: "credential",
          type: "text",
          validate: ((value: unknown, { siblingData }: any) =>
            ValidateCredentialName(
              value,
              Boolean(siblingData?.emails?.length),
            )) as any,
          admin: {
            description: "Name of the credential with the mail server.",
          },
        },
      ],
    },
  ],
};

export default Pipelines;
