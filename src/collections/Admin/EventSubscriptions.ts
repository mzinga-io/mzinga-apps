import httpStatus from "http-status";
import APIError from "mzinga/dist/errors/APIError";
import type { FieldBase } from "mzinga/dist/fields/config/types";
import type { CollectionConfig, Field } from "mzinga/types";
import DeliveryLogField from "../../components/fields/DeliveryLogField";
import SigningSecretField from "../../components/fields/SigningSecretField";
import { Outbox } from "../../events/outbox/OutboxStore";
import {
  ActiveSecrets,
  RotateSecrets,
  SecretKeys,
} from "../../events/subscriptions/Signing";
import {
  CheckUrlPolicy,
  EVENT_SUBSCRIPTIONS_SLUG,
  IsValidKey,
  MANAGED_WRITE_CONTEXT,
  RESPONSE_EXTRAS_CONTEXT,
  SECRET_WRITE_CONTEXT,
  SlugifyKey,
} from "../../events/subscriptions/SubscriptionModel";
import type { EventSubscriptionDoc } from "../../events/subscriptions/SubscriptionModel";
import {
  COLLECTION_LEVEL_HOOKS,
  FIELD_LEVEL_HOOKS,
} from "../../hooks/WebHooks";
import { eventSubscriptionsSync } from "../../hooks/WebHooksSync";
import { AccessUtils } from "../../utils/AccessUtils";
import { MZingaLogger } from "../../utils/MZingaLogger";
import { Slugs } from "../Slugs";

const access = new AccessUtils();

const ALL_EVENTS = Array.from(
  new Set([...COLLECTION_LEVEL_HOOKS, ...FIELD_LEVEL_HOOKS]),
);

// Collection configs are also bundled in the admin UI, where process may be undefined.
const serverEnv = (): Record<string, unknown> =>
  typeof process !== "undefined" ? process.env || {} : {};

type Sibling = {
  collectionSlug?: string;
  field?: string;
  events?: string[];
  targetType?: string;
  envelopeVersion?: string;
};

type ValidateArgs = {
  siblingData?: Sibling;
  data?: Sibling;
  payload?: {
    collections?: Record<string, { config: { fields: Field[] } }>;
  };
};

const collectionOf = (args: ValidateArgs, slug?: string) =>
  slug ? args.payload?.collections?.[slug] : undefined;

const randomSuffix = () => Math.random().toString(36).slice(2, 8);

const BuiltInCollectionOptions = () =>
  Object.keys(Slugs)
    .map((s) => ({ label: s, value: (Slugs as Record<string, unknown>)[s] }))
    .filter(
      (o): o is { label: string; value: string } => typeof o.value === "string",
    );

/**
 * Pending deliveries of a disabled or deleted subscription are cancelled
 * (ES5). Best effort: the relay also cancels them when it finds the
 * subscription gone or disabled.
 */
const CancelPending = async (id: string) => {
  try {
    await Outbox.store?.CancelForSubscription(id);
  } catch (error) {
    MZingaLogger.Instance?.warn(
      `[OUTBOX] Could not cancel the pending deliveries of subscription ${id}: ${error}`,
    );
  }
};

type SecretFields = Pick<
  EventSubscriptionDoc,
  "signingEnabled" | "signingSecrets" | "secretVersion" | "rotatedAt"
>;

/**
 * Signing secrets (ES2, ES3): only Mzinga writes them. Enabling signing
 * creates the first secret, returned once in the management API response;
 * disabling it drops the secrets.
 */
const ManageSecrets = ({
  req,
  originalDoc,
  data,
}: {
  req: { context?: Record<string, unknown> };
  originalDoc?: SecretFields;
  data?: SecretFields;
}) => {
  if (!data) return;
  if (!req?.context?.[SECRET_WRITE_CONTEXT]) {
    data.signingSecrets = originalDoc?.signingSecrets ?? [];
    data.secretVersion = originalDoc?.secretVersion ?? null;
    data.rotatedAt = originalDoc?.rotatedAt ?? null;
  }
  const enabled = data.signingEnabled ?? originalDoc?.signingEnabled;
  if (!enabled) {
    data.signingSecrets = [];
    data.secretVersion = null;
    data.rotatedAt = null;
    return;
  }
  const now = new Date();
  if (ActiveSecrets(data.signingSecrets, now).length) return;
  const version = (data.secretVersion || 0) + 1;
  const { secret, secrets } = RotateSecrets(
    data.signingSecrets,
    version,
    SecretKeys(serverEnv()),
    now,
    0,
  );
  data.signingSecrets = secrets;
  data.secretVersion = version;
  data.rotatedAt = now.toISOString();
  if (req.context) {
    req.context[RESPONSE_EXTRAS_CONTEXT] = { secret };
  }
};

/** Refuses changes to a subscription owned by a pipeline (ES4). */
const guardManaged = ({
  req,
  originalDoc,
  data,
}: {
  req: { context?: Record<string, unknown> };
  originalDoc?: { managedBy?: string | null };
  data?: { managedBy?: string | null };
}) => {
  const trusted = Boolean(req?.context?.[MANAGED_WRITE_CONTEXT]);
  if (originalDoc?.managedBy && !trusted) {
    throw new APIError(
      `This subscription is managed by ${originalDoc.managedBy}: change it there.`,
      httpStatus.FORBIDDEN,
    );
  }
  if (data && !trusted) {
    // Only Mzinga's own code (pipelines) sets the owner.
    data.managedBy = originalDoc?.managedBy ?? null;
  }
};

/**
 * Event subscriptions, one document per subscription (decision ES1). Admin
 * only (ES4). The registry reads them on every pod through a change stream.
 */
const EventSubscriptions: CollectionConfig = {
  slug: EVENT_SUBSCRIPTIONS_SLUG,
  labels: { singular: "Event subscription", plural: "Event subscriptions" },
  access: {
    ...access.GetIsAdminOnly(),
  },
  admin: {
    useAsTitle: "key",
    defaultColumns: [
      "key",
      "collectionSlug",
      "events",
      "targetType",
      "envelopeVersion",
      "enabled",
    ],
    group: "Admin",
    description:
      "What Mzinga sends, and where, when documents change. Also managed through /api/management/v1/event-subscriptions.",
  },
  hooks: {
    beforeChange: [
      ({ req, originalDoc, data }) => {
        guardManaged({ req, originalDoc, data });
        ManageSecrets({ req, originalDoc, data });
        return data;
      },
    ],
    beforeDelete: [
      async ({ req, id }) => {
        const doc = await req.payload.findByID({
          collection: EVENT_SUBSCRIPTIONS_SLUG,
          id,
          depth: 0,
          overrideAccess: true,
          req,
        });
        guardManaged({ req, originalDoc: doc as { managedBy?: string } });
      },
    ],
    // The change stream applies committed changes on every instance; this
    // reload covers the saving instance when change streams are unavailable.
    afterChange: [
      async ({ doc, previousDoc }) => {
        eventSubscriptionsSync.RequestReload();
        if (doc?.enabled === false && previousDoc?.enabled !== false) {
          await CancelPending(String(doc.id));
        }
        return doc;
      },
    ],
    afterDelete: [
      async ({ doc }) => {
        eventSubscriptionsSync.RequestReload();
        await CancelPending(String(doc?.id));
        return doc;
      },
    ],
  },
  fields: [
    {
      name: "key",
      type: "text",
      unique: true,
      index: true,
      admin: {
        description:
          "Stable identifier for infrastructure as code: lower-case letters, digits and dashes. Generated when empty.",
      },
      hooks: {
        beforeValidate: [
          ({ value, data }) => {
            if (value) {
              return value;
            }
            const base = SlugifyKey(
              [data?.collectionSlug, ...(data?.events || [])]
                .filter(Boolean)
                .join("-"),
            ).slice(0, 56);
            return `${base}-${randomSuffix()}`;
          },
        ],
      },
      validate: (value) =>
        IsValidKey(value) ||
        "Use 1 to 64 lower-case letters, digits and dashes (no dash at the start or end).",
    },
    {
      name: "description",
      type: "text",
    },
    {
      name: "enabled",
      type: "checkbox",
      defaultValue: true,
      admin: {
        position: "sidebar",
        description:
          "Disabling cancels the deliveries still waiting for this subscription.",
      },
    },
    {
      name: "collectionSlug",
      label: "Collection",
      type: "select",
      required: true,
      // Completed with every collection of the running config (custom
      // entities and plugins included) by ConfigUtils.AddWebHooksCollectionOptions.
      options: BuiltInCollectionOptions(),
      admin: {
        description:
          "Any collection: built-in, custom entity or plugin (see GET /api/management/v1/event-types).",
      },
    },
    {
      name: "field",
      type: "text",
      admin: {
        description:
          "Top-level field name, for field hooks (beforeValidate, beforeChange, afterChange, afterRead).",
      },
      validate: (value, args) => {
        if (!value) {
          return true;
        }
        const a = args as unknown as ValidateArgs;
        const collection = collectionOf(a, a.siblingData?.collectionSlug);
        if (
          collection &&
          !collection.config.fields.some((f) => (f as FieldBase).name === value)
        ) {
          return `"${value}" is not a top-level field of ${a.siblingData?.collectionSlug}`;
        }
        return true;
      },
    },
    {
      name: "events",
      type: "select",
      hasMany: true,
      required: true,
      options: ALL_EVENTS,
      validate: (value, args) => {
        const events = (value as string[]) || [];
        if (!events.length) {
          return "Choose at least one event";
        }
        const a = args as unknown as ValidateArgs;
        const allowed = a.siblingData?.field
          ? FIELD_LEVEL_HOOKS
          : COLLECTION_LEVEL_HOOKS;
        const invalid = events.filter((e) => !allowed.includes(e));
        if (invalid.length) {
          return a.siblingData?.field
            ? `With a field, events must be field hooks: ${FIELD_LEVEL_HOOKS.join(", ")}`
            : `Not a collection hook: ${invalid.join(", ")}`;
        }
        return true;
      },
    },
    {
      name: "targetType",
      label: "Target",
      type: "select",
      required: true,
      defaultValue: "http",
      options: [
        { label: "HTTP", value: "http" },
        { label: "RabbitMQ", value: "rabbitmq" },
      ],
    },
    {
      name: "url",
      type: "text",
      admin: {
        condition: (_, siblingData) => siblingData?.targetType === "http",
      },
      validate: (value, args) => {
        const a = args as unknown as ValidateArgs;
        if (a.siblingData?.targetType !== "http") {
          return true;
        }
        if (!value) {
          return "URL is required for HTTP targets";
        }
        return CheckUrlPolicy(value as string, serverEnv()) ?? true;
      },
    },
    {
      name: "envelopeVersion",
      type: "select",
      // v1 stays the default in 1.x (decisions EV1, ES8); 2.0 switches to v2.
      defaultValue: "1",
      options: [
        { label: "v1 (current payload)", value: "1" },
        { label: "v2 (CloudEvents envelope)", value: "2" },
      ],
      admin: {
        description:
          "v2 events go through the outbox (retried, logged) and can be signed. RabbitMQ v2 events go to the `mzinga_events_v2` exchange.",
      },
    },
    {
      name: "signingEnabled",
      label: "Sign deliveries",
      type: "checkbox",
      defaultValue: false,
      admin: {
        description:
          "Standard Webhooks signatures (webhook-id, webhook-timestamp, webhook-signature). HTTP targets with envelope v2 only.",
      },
      validate: (value, args) => {
        if (!value) return true;
        const a = args as unknown as ValidateArgs;
        if (a.siblingData?.targetType !== "http") {
          return "Signing applies to HTTP targets only";
        }
        if (String(a.siblingData?.envelopeVersion ?? "1") !== "2") {
          return "Signing needs envelope v2 (v1 requests stay unchanged in 1.x)";
        }
        return true;
      },
    },
    {
      // Encrypted (AES-256-GCM); never returned by the API.
      name: "signingSecrets",
      type: "json",
      hidden: true,
    },
    {
      name: "secretVersion",
      type: "number",
      admin: {
        readOnly: true,
        condition: (data) => Boolean(data?.signingEnabled),
      },
    },
    {
      name: "rotatedAt",
      type: "date",
      admin: {
        readOnly: true,
        condition: (data) => Boolean(data?.signingEnabled),
      },
    },
    {
      name: "signingSecret",
      type: "ui",
      admin: {
        condition: (data) => Boolean(data?.signingEnabled),
        components: { Field: SigningSecretField },
      },
    },
    {
      name: "deliveryLog",
      type: "ui",
      admin: {
        components: {
          Field: DeliveryLogField,
        },
      },
    },
    {
      name: "managedBy",
      type: "text",
      admin: {
        position: "sidebar",
        readOnly: true,
        description:
          "Set for subscriptions owned by a pipeline: change them there.",
      },
    },
  ],
};

export default EventSubscriptions;
