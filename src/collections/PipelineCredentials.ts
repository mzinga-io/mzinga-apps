import httpStatus from "http-status";
import APIError from "mzinga/dist/errors/APIError";
import ValidationError from "mzinga/dist/errors/ValidationError";
import type {
  CollectionAfterChangeHook,
  CollectionAfterDeleteHook,
  CollectionBeforeDeleteHook,
  CollectionBeforeValidateHook,
  CollectionConfig,
  Field,
} from "mzinga/types";
import SecretValueField from "../components/fields/SecretValueField";
import { ValidateDatasets } from "../pipelines/Sql";
import { CheckUrlPolicy } from "../events/subscriptions/SubscriptionModel";
import {
  AI_PROVIDERS,
  DEEPL_SERVERS,
  DeeplPlan,
  AiProvider,
  CleanCredential,
  CREDENTIAL_TYPES,
  CredentialDoc,
  CredentialType,
  HasAiAddress,
  IsHostAllowed,
  IsWaitingForSecret,
  NeedsAdminForAddress,
  NeedsAdminForStorage,
  NewInternalServers,
  PIPELINE_CREDENTIALS_SLUG,
  SecretNamesOf,
  TakeSecrets,
  UsesField,
  ValidateAiAddress,
  ValidateAiModels,
  ValidateBootstrapServers,
  ValidateBuckets,
  ValidateDatabricksServer,
  ValidateGuid,
  ValidateHttpPath,
  ValidateLakeScopes,
  ValidateQueryResults,
  ValidateSqlEndpoint,
  ValidateHosts,
  ValidateRegion,
  ValidateSendName,
  ValidateServer,
  ValidateTokenPath,
} from "../pipelines/CredentialModel";
import { CredentialStore } from "../pipelines/CredentialStore";
import {
  CONNECT_ENDPOINT,
  TESTED_CONTEXT,
} from "../pipelines/setup/ConnectEndpoint";
import {
  SetupGuideOf,
  ValidateGuideAnswers,
} from "../pipelines/setup/SetupGuides";
import {
  MANUAL_SYSTEMS,
  ManualSystemOf,
} from "../pipelines/setup/ManualSystems";
import CredentialSystemField from "../components/fields/CredentialSystemField";
import ConnectSystemLink, {
  ConnectSystemField,
} from "../components/ConnectSystemLink";
import {
  FindKestraExpressions,
  FixedUrlProblem,
  PIPELINES_SLUG,
  ValidateCredentialName,
  ValidateHeaderNameSyntax,
  ValidateRecipients,
} from "../pipelines/PipelineModel";
import { AccessUtils, Roles } from "../utils/AccessUtils";
import { MZingaLogger } from "../utils/MZingaLogger";
import { SetOwner } from "./Pipelines";
import { HelpField, HelpInList } from "../components/HelpLink";
import { Slugs } from "./Slugs";

const access = new AccessUtils();

/** Changes to the Secret, from beforeValidate to afterChange of one document. */
const CHANGES_CONTEXT = "mzingaCredentialChanges";

const serverEnv = (): Record<string, unknown> =>
  typeof process !== "undefined" ? process.env || {} : {};

const unavailable = () =>
  new APIError(
    "Credentials can only be saved where the Helm chart installed Kestra (kestra.enabled).",
    httpStatus.NOT_IMPLEMENTED,
    null,
    true,
  );

const store = async (changes: Record<string, string | null>) => {
  try {
    await CredentialStore.Apply(changes);
  } catch (error) {
    // The message names the resource and the status, never a value.
    MZingaLogger.Instance?.error(
      `[PIPELINES] Credentials not saved: ${(error as Error)?.message}`,
    );
    throw new APIError(
      "The secrets could not be saved in Kubernetes. Try again; the log of this instance has the reason.",
      httpStatus.BAD_GATEWAY,
      null,
      true,
    );
  }
};

/** With only the address of the system, its server is the one to send to. */
const FillHosts = (
  data: Record<string, any>,
  type: CredentialType,
  existing?: CredentialDoc,
) => {
  const address = data.systemAddress ?? existing?.systemAddress;
  if (
    UsesField(type, "hosts") &&
    !(data.hosts === undefined ? existing?.hosts : data.hosts)?.length &&
    address &&
    signInUrl(address) === true
  ) {
    data.hosts = [new URL(address).hostname];
  }
};

/**
 * Takes the secret values out before anything else sees the document: they
 * are never stored in the database (K7).
 */
export const TakeCredentialSecrets: CollectionBeforeValidateHook = ({
  data,
  originalDoc,
  operation,
  req,
}) => {
  if (!data) {
    return data;
  }
  const existing =
    operation === "update" ? (originalDoc as CredentialDoc) : undefined;
  const fixed = existing
    ? ["name", "type"].filter(
        (field) => data[field] !== undefined && data[field] !== existing[field],
      )
    : [];
  const type = (existing?.type ?? data.type) as CredentialType;
  FillHosts(data, type, existing);
  const taken = TakeSecrets(data, existing);
  const problems = [
    ...fixed.map((field) => ({
      field,
      message: "This can't be changed: create a new credential.",
    })),
    ...FindKestraExpressions(taken.data),
    // Without a type the only useful message is that the type is missing.
    ...(CREDENTIAL_TYPES.includes(type) ? taken.problems : []),
    // No user: Mzinga's own code, through the Local API.
    ...(req.user && !(req.user as any).roles?.includes(Roles.Admin)
      ? [
          ...(NeedsAdminForAddress(taken.data, existing)
            ? [
                {
                  field: "address",
                  message:
                    "Only an admin can set the server of an AI credential, because it may be an internal one.",
                },
              ]
            : []),
          ...(NeedsAdminForStorage(taken.data, existing)
            ? [
                {
                  field: "storageAddress",
                  message:
                    "Only an admin can set another server for S3, because it may be an internal one.",
                },
              ]
            : []),
          ...NewInternalServers(taken.data, existing).map((field) => ({
            field,
            message: "Only an admin can use an internal server.",
          })),
        ]
      : []),
  ];
  if (problems.length) {
    throw new ValidationError(problems);
  }
  const changed = Object.keys(taken.changes).length > 0;
  if (changed && !CredentialStore.IsAvailable()) {
    throw unavailable();
  }
  req.context[CHANGES_CONTEXT] = {
    ...(req.context[CHANGES_CONTEXT] as object),
    [existing?.id ?? "new"]: taken.changes,
  };
  // An address left from another provider would only confuse.
  if (
    type === "ai" &&
    !HasAiAddress(taken.data.provider ?? existing?.provider)
  ) {
    taken.data.address = null;
  }
  return {
    ...CleanCredential(taken.data, type),
    secretsUpdatedAt: changed
      ? new Date().toISOString()
      : ((existing?.secretsUpdatedAt as string) ?? null),
    // Of the secret that is there now, so a new one without a test clears it.
    testedAt: req.context[TESTED_CONTEXT]
      ? new Date().toISOString()
      : changed
        ? null
        : ((existing?.testedAt as string) ?? null),
  };
};

/** Inside the transaction: when Kubernetes refuses, the document isn't saved either. */
export const StoreCredentialSecrets: CollectionAfterChangeHook = async ({
  doc,
  operation,
  req,
}) => {
  const all = (req.context[CHANGES_CONTEXT] || {}) as Record<
    string,
    Record<string, string | null>
  >;
  const key = operation === "create" ? "new" : doc.id;
  const changes = all[key];
  delete all[key];
  if (changes) {
    await store(changes);
  }
  return doc;
};

const pipelinesUsing = async (name: string, req: any): Promise<string[]> => {
  const { docs } = await req.payload.find({
    collection: PIPELINES_SLUG,
    where: {
      or: [
        "trigger.credential",
        "steps.credential",
        "steps.steps.credential",
        "publications.credential",
        "onError.credential",
      ].map((path) => ({ [path]: { equals: name } })),
    },
    limit: 5,
    depth: 0,
    overrideAccess: true,
    req,
  });
  return docs.map((doc: any) => doc.name);
};

export const RefuseWhenUsed: CollectionBeforeDeleteHook = async ({
  id,
  req,
}) => {
  const doc: any = await req.payload.findByID({
    collection: PIPELINE_CREDENTIALS_SLUG,
    id,
    depth: 0,
    overrideAccess: true,
    disableErrors: true,
    req,
  } as any);
  if (!doc) {
    return;
  }
  const names = await pipelinesUsing(doc.name, req);
  if (names.length) {
    // Only who sees every pipeline gets their names.
    const which = access.GetIsPipelinesAdmin({ req } as any)
      ? `: ${names.join(", ")}`
      : "";
    throw new APIError(
      `A pipeline still uses this credential${which}.`,
      httpStatus.CONFLICT,
      null,
      true,
    );
  }
  if (SecretNamesOf(doc).length && !CredentialStore.IsAvailable()) {
    throw unavailable();
  }
};

export const RemoveCredentialSecrets: CollectionAfterDeleteHook = async ({
  doc,
}) => {
  await store(
    Object.fromEntries(SecretNamesOf(doc as any).map((name) => [name, null])),
  );
  return doc;
};

const typeUses =
  (field: string) =>
  (_: unknown, siblingData: any): boolean =>
    UsesField(siblingData?.type, field);

const typeIs =
  (...types: CredentialType[]) =>
  (_: unknown, siblingData: any): boolean =>
    types.includes(siblingData?.type);

/** Whoever follows the guide brings it back together with the secret. */
const isStillToCome = (value: any, data: any): boolean =>
  Boolean(data?.guide && data.secretLater) &&
  (value === undefined || value === null || !value.length);

/** A field some types use: shown and checked only for those. */
const plain = (
  field: Record<string, any> & { name: string },
  validate?: (value: any, siblingData: any) => true | string,
): Field =>
  ({
    type: "text",
    ...field,
    ...(validate
      ? {
          validate: (value: unknown, { siblingData }: any) =>
            UsesField(siblingData?.type, field.name) &&
            !isStillToCome(value, siblingData)
              ? validate(value, siblingData)
              : true,
        }
      : {}),
    admin: { ...field.admin, condition: typeUses(field.name) },
  }) as unknown as Field;

const required = (value: unknown): true | string =>
  typeof value === "string" && value.trim()
    ? /\p{Cc}/u.test(value)
      ? "No line breaks or control characters."
      : true
    : "This field is required.";
const optional = (value: unknown): true | string =>
  value ? required(value) : true;
const oneOf =
  (...values: string[]) =>
  (value: unknown): true | string =>
    values.includes(value as string)
      ? true
      : `Choose one of: ${values.join(", ")}.`;
const port = (value: unknown): true | string =>
  Number.isInteger(value) && (value as number) > 0 && (value as number) < 65536
    ? true
    : "Use a port from 1 to 65535.";

/** Tokens are requested from here: the same rules as for a pipeline's URL. */
const signInUrl = (value: unknown): true | string => {
  if (typeof value !== "string" || !value) {
    return "This field is required.";
  }
  const refused = CheckUrlPolicy(value, serverEnv()) ?? FixedUrlProblem(value);
  if (refused) {
    return refused;
  }
  const { username, password, hash } = new URL(value);
  return username || password || hash
    ? "No user name, password or # in the URL."
    : true;
};

/** The tenant's list of allowed servers counts for every server of a credential. */
const allowedServers =
  (validate: (value: unknown) => true | string) =>
  (value: unknown): true | string => {
    const valid = validate(value);
    if (valid !== true) {
      return valid;
    }
    const refused = (Array.isArray(value) ? value : [value])
      // For *.example.com, any name below it.
      .map((server) => String(server).replace(/^\*/, "any"))
      .map((server) => CheckUrlPolicy(`https://${server}`, serverEnv()))
      .find(Boolean);
    return refused ?? true;
  };

/** The provider's server follows the same rules as a pipeline's URL. */
const aiProvider = (value: unknown): true | string => {
  const valid = oneOf(...Object.keys(AI_PROVIDERS))(value);
  const server = AI_PROVIDERS[value as AiProvider];
  return valid === true && server
    ? (CheckUrlPolicy(`https://${server}`, serverEnv()) ?? true)
    : valid;
};

/** The tenant's list of allowed servers counts for the clouds' own ones too. */
const cloudServers = ({ type, region, ...data }: any): true | string => {
  const [storage, ai, lake] = {
    aws: [
      `s3.${region}.amazonaws.com`,
      `bedrock-runtime.${region}.amazonaws.com`,
      `athena.${region}.amazonaws.com`,
    ],
    google: [
      "storage.googleapis.com",
      `${region}-aiplatform.googleapis.com`,
      "bigquery.googleapis.com",
    ],
    alibaba: [
      `oss-${region}.aliyuncs.com`,
      undefined,
      `service.${region}.maxcompute.aliyun.com`,
    ],
  }[type as "aws" | "google" | "alibaba"];
  return allowedServers(() => true)([
    ...(data.buckets?.length && !data.storageAddress ? [storage] : []),
    ...(data.models?.length && region && ai ? [ai] : []),
    ...(data.datasets?.length ? [lake] : []),
  ]);
};

/** Taken out by TakeCredentialSecrets, so the database never has a value. */
const secret = (
  name: string,
  label: string,
  ...types: CredentialType[]
): Field => ({
  name,
  label,
  type: "text",
  admin: {
    condition: typeIs(...types),
    components: { Field: SecretValueField },
  },
});

const secretList = (
  name: string,
  label: string,
  type: CredentialType,
  validateName: (value: unknown) => true | string,
  description: string,
): Field => ({
  name,
  label,
  type: "array",
  maxRows: 20,
  admin: { condition: typeIs(type), description },
  fields: [
    {
      type: "row",
      fields: [
        {
          name: "name",
          type: "text",
          required: true,
          validate: validateName as any,
        },
        {
          name: "value",
          type: "text",
          admin: { components: { Field: SecretValueField } },
        },
      ],
    },
  ],
});

const options = (labels: Record<string, string>) =>
  Object.entries(labels).map(([value, label]) => ({ value, label }));

/**
 * What pipelines sign in with (K7, K27). Same access as pipelines: `admin`
 * and `pipelines-admin` all of them, custom roles the ones they own.
 */
const PipelineCredentials: CollectionConfig = {
  slug: PIPELINE_CREDENTIALS_SLUG,
  labels: { singular: "Pipeline credential", plural: "Pipeline credentials" },
  admin: {
    components: {
      BeforeListTable: [ConnectSystemLink, HelpInList("pipeline-credentials")],
    },
    useAsTitle: "name",
    defaultColumns: [
      "name",
      "type",
      "owner",
      "missingSecrets",
      "secretsUpdatedAt",
    ],
    group: "Pipelines",
    description:
      "How pipelines sign in to other systems. Saving a secret restarts Kestra, which takes about a minute.",
  },
  access: {
    create: access.GetCanUsePipelines,
    read: access.GetIsPipelinesAdminOrOwnerAccess,
    update: access.GetIsPipelinesAdminOrOwnerAccess,
    delete: access.GetIsPipelinesAdminOrOwnerAccess,
  },
  hooks: {
    beforeValidate: [TakeCredentialSecrets],
    beforeChange: [SetOwner],
    afterChange: [StoreCredentialSecrets],
    beforeDelete: [RefuseWhenUsed],
    afterDelete: [RemoveCredentialSecrets],
  },
  endpoints: [CONNECT_ENDPOINT],
  fields: [
    HelpField("pipeline-credentials"),
    {
      name: "guide",
      label: "Guided setup",
      type: "text",
      validate: ((value: unknown, { siblingData }: any) =>
        !value || SetupGuideOf(value)?.type === siblingData?.type
          ? true
          : "There is no such guide for this type.") as any,
      // Shows the way to the steps, not the value.
      admin: { components: { Field: ConnectSystemField } },
    },
    {
      name: "name",
      type: "text",
      required: true,
      unique: true,
      validate: ((value: unknown) =>
        ValidateCredentialName(value, true)) as any,
      admin: {
        description:
          "Pipelines refer to it by this name. It can't be changed later.",
      },
    },
    { name: "description", type: "textarea", maxLength: 2000 },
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
          "Users with a custom role see and use only the credentials they own.",
      },
    },
    {
      name: "system",
      type: "text",
      validate: ((value: unknown) =>
        !value || ManualSystemOf(value)
          ? true
          : `Use one of: ${MANUAL_SYSTEMS.map(({ id }) => id).join(", ")}.`) as any,
      admin: {
        components: { Field: CredentialSystemField },
        condition: (data) => !data?.guide,
      },
    },
    {
      name: "type",
      type: "select",
      required: true,
      options: options({
        basic: "User name and password (Basic)",
        bearer: "Bearer token",
        "api-key": "API key",
        headers: "Several headers",
        oauth2: "OAuth 2.0 client credentials",
        login: "Login request",
        amqp: "AMQP connection",
        kafka: "Kafka connection",
        smtp: "Mail server",
        ai: "AI provider",
        aws: "Amazon Web Services: S3, Athena, Bedrock",
        google: "Google Cloud: Cloud Storage, BigQuery, Vertex AI",
        "azure-storage": "Azure Blob Storage",
        alibaba: "Alibaba Cloud: OSS, MaxCompute",
        deepl: "DeepL",
        databricks: "Databricks",
        fabric: "Microsoft Fabric: warehouse",
        trino: "Trino",
      } satisfies Record<CredentialType, string>),
      admin: { description: "It can't be changed later." },
    },
    {
      name: "secretLater",
      label: "Add the secret later",
      type: "checkbox",
      defaultValue: false,
      admin: {
        description:
          "Saves the credential without its secret, so that someone else can enter it. Pipelines can name it, but can't be enabled before.",
        condition: (data) => !data?.id || IsWaitingForSecret(data as any),
      },
    },
    plain(
      {
        name: "provider",
        type: "select",
        options: options({
          openai: "OpenAI",
          "azure-openai": "Azure OpenAI",
          gemini: "Google Gemini",
          anthropic: "Anthropic",
          mistral: "Mistral AI",
          ollama: "Ollama",
          compatible: "Other server with an OpenAI-compatible API",
        } satisfies Record<AiProvider, string>),
      },
      aiProvider,
    ),
    {
      name: "address",
      type: "text",
      validate: ((value: unknown, { siblingData }: any) => {
        if (siblingData?.type !== "ai" || !HasAiAddress(siblingData.provider)) {
          return true;
        }
        const valid = signInUrl(value);
        return valid === true
          ? ValidateAiAddress(value, siblingData.provider)
          : valid;
      }) as any,
      admin: {
        description:
          "Of the server, e.g. https://example.openai.azure.com, http://ollama.example.com:11434 or https://llm.example.com/v1. Except for Azure, only an admin can set it.",
        condition: (_, siblingData) =>
          siblingData?.type === "ai" && HasAiAddress(siblingData.provider),
      },
    },
    plain(
      {
        name: "models",
        hasMany: true,
        admin: {
          description:
            "The models that pipelines may use, as the provider writes them. With Azure: the names of the deployments. With Bedrock: IDs of models or inference profiles. The first is used when a step names none.",
        },
      },
      (value, data) =>
        ["aws", "google"].includes(data?.type) && !value?.length
          ? true
          : ValidateAiModels(value),
    ),
    plain(
      {
        name: "deeplPlan",
        label: "Account",
        type: "select",
        options: options({
          free: "DeepL API Free: the key ends in :fx",
          pro: "DeepL API Pro",
        } satisfies Record<DeeplPlan, string>),
      },
      (value) => {
        const server = DEEPL_SERVERS[value as DeeplPlan];
        return server
          ? allowedServers(() => true)(server)
          : "This field is required.";
      },
    ),
    plain({ name: "accountName", label: "Storage account" }, (value) => {
      const valid = typeof value === "string" && /^[a-z0-9]{3,24}$/.test(value);
      return valid
        ? allowedServers(() => true)(`${value}.blob.core.windows.net`)
        : "Use the name of the storage account: 3 to 24 small letters and digits.";
    }),
    plain(
      {
        name: "storageAccess",
        label: "Sign in with",
        type: "select",
        defaultValue: "key",
        options: options({ key: "Account key", sas: "SAS token" }),
        admin: {
          description:
            "An account key opens everything in the storage account. A SAS token can be limited to one container and to a time.",
        },
      },
      oneOf("key", "sas"),
    ),
    plain({ name: "accessKeyId", label: "Access key ID" }, (value) =>
      typeof value === "string" && /^[A-Za-z0-9._-]{3,128}$/.test(value)
        ? true
        : "Use the ID of the access key.",
    ),
    secret("secretAccessKey", "Secret access key", "aws", "alibaba"),
    secret(
      "serviceAccount",
      "Key file of the service account (JSON)",
      "google",
    ),
    plain({
      name: "projectId",
      label: "Project",
      admin: { readOnly: true, description: "From the key file." },
    }),
    plain({
      name: "clientEmail",
      label: "Service account",
      admin: { readOnly: true, description: "From the key file." },
    }),
    plain(
      {
        name: "region",
        admin: {
          description:
            "Of the buckets and models, e.g. eu-west-1 (AWS), europe-west1 (Google) or eu-central-1 (Alibaba). Google needs it only for Vertex AI.",
        },
      },
      (value, data) => {
        const valid =
          data?.type === "google" && !value ? true : ValidateRegion(value);
        return valid === true ? cloudServers(data) : valid;
      },
    ),
    plain(
      {
        name: "storageAddress",
        label: "Address of another S3 server",
        admin: {
          description:
            "Optional. For storage that works like S3, e.g. https://s3.example.com. Only an admin can set it.",
        },
      },
      (value) => (value ? signInUrl(value) : true),
    ),
    plain(
      {
        name: "buckets",
        label: "Buckets or containers",
        hasMany: true,
        admin: {
          description: "The only ones that pipelines may use.",
        },
      },
      ValidateBuckets,
    ),
    plain(
      {
        name: "datasets",
        label: "Data lake: datasets, databases, schemas or projects",
        hasMany: true,
        admin: {
          description:
            "The only ones that pipelines may use: datasets of BigQuery, databases of Athena, projects of MaxCompute, schemas of Fabric, and in Databricks and Trino a catalog with a schema, such as main.sales. Give the account there the same limits: they are the ones that hold.",
        },
      },
      (value, data) => {
        const scopes = ValidateLakeScopes(value, data?.type);
        const valid = scopes === true ? ValidateDatasets(value) : scopes;
        return valid === true &&
          data?.type === "google" &&
          data.datasets?.length
          ? cloudServers(data)
          : valid;
      },
    ),
    plain(
      {
        name: "lakeAccess",
        label: "Data lake: pipelines may",
        type: "select",
        defaultValue: "read",
        options: options({ read: "Only read", change: "Read and change" }),
      },
      (value) => (value ? oneOf("read", "change")(value) : true),
    ),
    plain(
      {
        name: "queryGigabytes",
        label: "BigQuery: most gigabytes for a query",
        type: "number",
        defaultValue: 100,
        admin: {
          description:
            "BigQuery bills what a query reads. One that would read more fails, without a cost.",
        },
      },
      (value, data) =>
        !data?.datasets?.length ||
        (typeof value === "number" && value > 0 && value <= 1_000_000)
          ? true
          : "Use a number from 0.01 to 1,000,000.",
    ),
    plain(
      {
        name: "queryResults",
        label: "Athena: folder for the results",
        admin: {
          description:
            "Athena writes the rows of every query here, e.g. s3://my-bucket/athena/. Let a rule of the bucket delete them. Set a limit for the cost in Athena's workgroup.",
        },
      },
      (value, data) =>
        value || data?.datasets?.length ? ValidateQueryResults(value) : true,
    ),
    {
      name: "systemAddress",
      label: "Address of the system",
      type: "text",
      validate: ((value: unknown, { siblingData }: any) =>
        !value || !UsesField(siblingData?.type, "hosts")
          ? true
          : signInUrl(value) !== true
            ? signInUrl(value)
            : // Without servers, the one of this address is taken.
              !siblingData?.hosts?.length ||
                IsHostAllowed(String(value), siblingData.hosts)
              ? true
              : "It must be on one of the servers of this credential.") as any,
      admin: {
        description:
          "Optional, for example https://gitlab.example.com. A step of the type Work tool uses it when its own address is empty.",
        condition: typeUses("hosts"),
      },
    },
    plain(
      {
        name: "hosts",
        label: "Servers",
        hasMany: true,
        admin: {
          description:
            "The only servers this credential is sent to: api.example.com, or *.example.com for every name below it. Empty: the server of the address above.",
        },
      },
      (value, data) =>
        !value?.length && data?.systemAddress
          ? true
          : allowedServers(ValidateHosts)(value),
    ),
    plain(
      {
        name: "loginUrl",
        label: "Login URL",
        admin: {
          description:
            "Every run sends a POST here first, and uses the token from the answer.",
        },
      },
      signInUrl,
    ),
    plain(
      {
        name: "loginFormat",
        type: "select",
        defaultValue: "json",
        options: options({ json: "JSON", form: "Form" }),
      },
      oneOf("json", "form"),
    ),
    secretList(
      "loginFields",
      "Fields to send",
      "login",
      (value) =>
        typeof value === "string" && /^[A-Za-z0-9_.-]{1,100}$/.test(value)
          ? true
          : "Use letters, digits and _ . -",
      "What the login expects, e.g. username and password. All values are kept as secrets.",
    ),
    plain(
      {
        name: "tokenIn",
        label: "Token is in",
        type: "select",
        defaultValue: "body",
        options: options({ body: "The body (JSON)", header: "A header" }),
        admin: {
          description:
            "From the body it is kept encrypted. From a header Kestra keeps it readable in the data of the run.",
        },
      },
      oneOf("body", "header"),
    ),
    plain(
      {
        name: "tokenPath",
        label: "Name of the token",
        admin: {
          description:
            "In the body: token, or data.accessToken when it is inside another object. Otherwise the name of the header.",
        },
      },
      (value, data) => ValidateTokenPath(value, data?.tokenIn),
    ),
    plain({ name: "tokenUrl", label: "Token URL" }, signInUrl),
    plain({ name: "clientId", label: "Client ID" }, required),
    secret("clientSecret", "Client secret", "oauth2", "fabric"),
    plain({ name: "scope", label: "Scope" }, optional),
    plain({ name: "audience", label: "Audience" }, optional),
    plain(
      {
        name: "clientAuthentication",
        type: "select",
        defaultValue: "basic",
        options: options({
          basic: "Basic authentication",
          body: "In the body",
        }),
      },
      oneOf("basic", "body"),
    ),
    plain({ name: "host", label: "Server" }, (value, data) =>
      allowedServers(
        data?.type === "databricks" ? ValidateDatabricksServer : ValidateServer,
      )(value),
    ),
    plain(
      {
        name: "httpPath",
        label: "HTTP path",
        admin: {
          description:
            "Of the SQL warehouse, in its connection details, e.g. /sql/1.0/warehouses/abc123.",
        },
      },
      ValidateHttpPath,
    ),
    plain({ name: "tenantId", label: "Tenant ID" }, ValidateGuid),
    plain(
      {
        name: "sqlEndpointId",
        label: "SQL endpoint",
        admin: {
          description:
            "The first part of the warehouse's SQL connection string, before .datawarehouse.fabric.microsoft.com.",
        },
      },
      (value) => {
        const valid = ValidateSqlEndpoint(value);
        return valid === true
          ? allowedServers(() => true)([
              `${value}.datawarehouse.fabric.microsoft.com`,
              "login.microsoftonline.com",
            ])
          : valid;
      },
    ),
    plain({ name: "warehouseId", label: "Warehouse ID" }, ValidateGuid),
    plain({ name: "port", type: "number" }, port),
    plain({ name: "virtualHost", defaultValue: "/" }, optional),
    plain({ name: "tls", label: "TLS", type: "checkbox", defaultValue: true }),
    plain(
      { name: "bootstrapServers", hasMany: true },
      allowedServers(ValidateBootstrapServers),
    ),
    plain(
      {
        name: "securityProtocol",
        type: "select",
        defaultValue: "SASL_SSL",
        options: ["SASL_SSL", "SSL", "SASL_PLAINTEXT", "PLAINTEXT"],
      },
      oneOf("SASL_SSL", "SSL", "SASL_PLAINTEXT", "PLAINTEXT"),
    ),
    plain(
      {
        name: "saslMechanism",
        type: "select",
        defaultValue: "PLAIN",
        options: ["PLAIN", "SCRAM-SHA-256", "SCRAM-SHA-512"],
      },
      (value, data) =>
        String(data?.securityProtocol).startsWith("SASL")
          ? oneOf("PLAIN", "SCRAM-SHA-256", "SCRAM-SHA-512")(value)
          : true,
    ),
    plain(
      {
        name: "transportStrategy",
        label: "Encryption",
        type: "select",
        defaultValue: "SMTP_TLS",
        options: options({
          SMTP_TLS: "STARTTLS (usually port 587)",
          SMTPS: "TLS (usually port 465)",
          SMTP: "None",
        }),
      },
      oneOf("SMTP_TLS", "SMTPS", "SMTP"),
    ),
    plain({ name: "username", label: "User name" }, (value, data) =>
      data?.type === "smtp" ||
      (data?.type === "kafka" &&
        !String(data?.securityProtocol).startsWith("SASL"))
        ? optional(value)
        : required(value),
    ),
    secret("password", "Password", "basic", "amqp", "kafka", "smtp", "trino"),
    secret("storageKey", "Account key or SAS token", "azure-storage"),
    secret("token", "Token", "bearer", "databricks"),
    secret("apiKey", "Key", "api-key", "ai", "deepl"),
    secretList(
      "secretHeaders",
      "Headers",
      "headers",
      ValidateHeaderNameSyntax,
      "Every request gets all of them.",
    ),
    plain(
      {
        name: "sendIn",
        type: "select",
        defaultValue: "header",
        options: options({ header: "Header", query: "Query parameter" }),
        admin: {
          description:
            "A query parameter ends up in logs along the way: use it only when the API has no other choice.",
        },
      },
      oneOf("header", "query"),
    ),
    plain(
      {
        name: "sendName",
        label: "Name of the header or parameter",
        defaultValue: "Authorization",
      },
      (value, data) => ValidateSendName(value, data?.sendIn),
    ),
    plain(
      {
        name: "sendPrefix",
        label: "Words before the value",
        admin: {
          description:
            "For example Bearer, or api-clients API-Key for Mzinga: the value follows after a space. Empty: only the value.",
        },
      },
      (value) =>
        !value || /^[A-Za-z0-9_-]{1,50}( [A-Za-z0-9_-]{1,50})?$/.test(value)
          ? true
          : "Use one or two words.",
    ),
    plain({ name: "from", label: "From" }, (value) =>
      ValidateRecipients([value], true) === true
        ? true
        : "Use an email address.",
    ),
    {
      name: "guideAnswers",
      type: "json",
      validate: ((value: unknown, { siblingData }: any) =>
        ValidateGuideAnswers(value, siblingData?.guide)) as any,
      admin: { disabled: true },
    },
    {
      name: "missingSecrets",
      label: "Waiting for",
      type: "text",
      hasMany: true,
      admin: {
        readOnly: true,
        position: "sidebar",
        description:
          "Enter these secrets and save. Until then, no pipeline that uses this credential can be enabled.",
        condition: (data) => IsWaitingForSecret(data as any),
      },
    },
    {
      name: "storedSecrets",
      label: "Secrets with a value",
      type: "text",
      hasMany: true,
      admin: {
        readOnly: true,
        position: "sidebar",
        description:
          "Secrets are kept in Kubernetes. Nobody can read them here.",
        condition: (data) => Boolean(data?.storedSecrets?.length),
      },
    },
    {
      name: "secretsUpdatedAt",
      type: "date",
      admin: {
        readOnly: true,
        position: "sidebar",
        condition: (data) => Boolean(data?.secretsUpdatedAt),
        date: { pickerAppearance: "dayAndTime" },
      },
    },
    {
      name: "testedAt",
      label: "Sign-in tested",
      type: "date",
      admin: {
        readOnly: true,
        position: "sidebar",
        condition: (data) => Boolean(data?.testedAt),
        date: { pickerAppearance: "dayAndTime" },
      },
    },
  ],
};

export default PipelineCredentials;
