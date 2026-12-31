import type { FieldBase } from "mzinga/dist/fields/config/types";
import type { CollectionConfig, Field } from "mzinga/types";
import {
  ALL_LOCALES,
  EventModeOf,
  IsFromPipeline,
  ResolveEventContext,
} from "../events/EventContext";
import {
  BuildEnvelope,
  CLOUDEVENTS_CONTENT_TYPE,
  EventSubject,
} from "../events/envelope";
import type { ResolvedEventContext } from "../events/EventContext";
import type { EventEnvelope } from "../events/envelope";
import { Outbox } from "../events/outbox/OutboxStore";
import type {
  OutboxDestination,
  OutboxSession,
} from "../events/outbox/OutboxStore";
import { Ulid } from "../events/ulid";
import {
  EnvelopeVersionOf,
  IsEnabled,
} from "../events/subscriptions/SubscriptionModel";
import type { EventSubscriptionDoc } from "../events/subscriptions/SubscriptionModel";
import { ForOthers } from "../removedFields/RemovedFields";
import { messageBusService } from "../messageBusService";
import type { Pipeline } from "../pipelines/PipelineModel";
import { MZingaLogger } from "../utils/MZingaLogger";
import { TransactionSession } from "../utils/TransactionUtils";
import { SafeUrl } from "../utils/LogRedaction";

export const FIELD_LEVEL_HOOKS = [
  "beforeValidate",
  "beforeChange",
  "afterChange",
  "afterRead",
];
export const COLLECTION_LEVEL_HOOKS = [
  "beforeOperation",
  "beforeValidate",
  "beforeChange",
  "afterChange",
  "beforeRead",
  "afterRead",
  "beforeDelete",
  "afterDelete",
  "afterError",
  "beforeLogin",
  "afterLogin",
  "afterLogout",
  "afterMe",
  "afterRefresh",
  "afterForgotPassword",
];

const HOOK_KEY_PREFIX = "HOOKSURL_";
const RABBITMQ_TARGET = "rabbitmq";
/** Marks dispatcher functions so they are never attached twice. */
export const DISPATCHER_MARKER = Symbol.for("mzinga.webhooks.dispatcher");

export type WebHookTarget =
  | { type: "http"; url: string }
  | { type: "rabbitmq" }
  /** Starts a run in Kestra; always through the outbox. */
  | { type: "pipeline" };

/**
 * 1: the current payload, on `mzinga_events` (frozen in 1.x, decision EV1).
 * 2: the CloudEvents envelope, on `mzinga_events_v2`; opt-in in 1.x.
 */
export type EnvelopeVersion = 1 | 2;

export type WebHookSubscription = {
  /** Routing key, e.g. HOOKSURL_STORIES_AFTERCHANGE */
  key: string;
  target: WebHookTarget;
  /** env: HOOKSURL_*; subscription: event-subscriptions (ES1); pipeline: pipelines (KI1). */
  source: "env" | "subscription" | "pipeline";
  envelopeVersion: EnvelopeVersion;
  /** Id of the event-subscriptions or pipelines document */
  subscriptionId?: string;
  /** pipelines only: "create", "update"; afterChange covers both. */
  operations?: string[];
  /** pipelines only: languages that start it; empty for all. */
  languages?: string[];
  /** pipelines only: its own changes start it too. */
  ownChanges?: boolean;
  /** event-subscriptions only */
  subscriptionKey?: string;
  /** event-subscriptions only: sign v2 HTTP deliveries (ES2). */
  signing?: boolean;
};

/** Anything but 2 is v1: stored subscriptions record their version. */
export const ParseEnvelopeVersion = (value: unknown): EnvelopeVersion =>
  String(value ?? "").trim() === "2" ? 2 : 1;

/**
 * HOOKSURL_* subscriptions: envelope v2 since Mzinga apps 2.0;
 * HOOKS_ENVELOPE_VERSION=1 keeps the 1.x payload.
 */
export const ParseEnvEnvelopeVersion = (value: unknown): EnvelopeVersion =>
  String(value ?? "").trim() === "1" ? 1 : 2;

/** False only for "false", "0", "no" or "off" (any case). */
const IsFalse = (value: unknown): boolean =>
  ["false", "0", "no", "off"].includes(
    String(value ?? "")
      .trim()
      .toLowerCase(),
  );

export const DEFAULT_MAX_HOPS = 5;

export const BuildHookKey = (
  collectionSlug: string,
  hookType: string,
  fieldName?: string,
): string =>
  `${HOOK_KEY_PREFIX}${collectionSlug}${
    fieldName ? `_FIELD_${fieldName}` : ""
  }_${hookType}`.toUpperCase();

/**
 * The events an enabled pipeline starts on, by routing key. afterDelete has no
 * operation, so it has a key of its own and no filter.
 */
export const PipelineEvents = (
  pipeline: Pipeline,
): { key: string; operations?: string[] }[] => {
  const { type, collectionSlug, operations } = pipeline.trigger || {};
  if (pipeline.enabled !== true || type !== "event" || !collectionSlug) {
    return [];
  }
  const changes = (operations || []).filter((o) => o !== "delete");
  return [
    ...(changes.length
      ? [
          {
            key: BuildHookKey(collectionSlug, "afterChange"),
            operations: changes,
          },
        ]
      : []),
    ...(operations?.includes("delete")
      ? [{ key: BuildHookKey(collectionSlug, "afterDelete") }]
      : []),
  ];
};

/**
 * Whether a change of this language, by this caller, starts the pipeline. Of
 * other subscriptions, always. A change in every language, or in one that isn't
 * known, starts it whatever the languages are: no change gets lost.
 */
export const IsWanted = (
  subscription: WebHookSubscription,
  { locale, origin }: ResolvedEventContext,
): boolean => {
  const { source, languages, ownChanges, subscriptionId } = subscription;
  return (
    source !== "pipeline" ||
    ((!languages?.length ||
      !locale ||
      locale === ALL_LOCALES ||
      languages.includes(locale)) &&
      (ownChanges === true || !IsFromPipeline(origin, subscriptionId)))
  );
};

const ParseTarget = (value: string): WebHookTarget | undefined => {
  const trimmed = (value || "").trim();
  if (!trimmed) {
    return undefined;
  }
  if (trimmed.toLowerCase() === RABBITMQ_TARGET) {
    return { type: "rabbitmq" };
  }
  return { type: "http", url: trimmed };
};

const TargetIdentity = (target: WebHookTarget): string =>
  target.type === "http" ? `http:${target.url}` : target.type;

/** A v1 and a v2 subscription to the same target are different deliveries. */
const SubscriptionIdentity = (subscription: WebHookSubscription): string =>
  `v${subscription.envelopeVersion}:${TargetIdentity(subscription.target)}`;

/**
 * In-memory list of the active subscriptions, from env variables
 * (HOOKSURL_*) and from the event-subscriptions collection.
 * Dispatchers read it on every call, so changes apply without touching
 * the collection hooks.
 */
export class WebHookRegistry {
  private envSubscriptions = new Map<string, WebHookSubscription[]>();
  private apiSubscriptions = new Map<string, WebHookSubscription[]>();
  private subscriptionDocs = new Map<string, EventSubscriptionDoc>();
  private subscriptionsLoaded = false;
  private pipelineSubscriptions = new Map<string, WebHookSubscription[]>();
  private pipelineDocs = new Map<string, Pipeline>();
  private pipelinesLoaded = false;
  private revision = 0;

  /**
   * Replaces the env subscriptions with the HOOKSURL_* entries of env.
   * They use envelope v2; `HOOKS_ENVELOPE_VERSION=1` keeps the 1.x payload.
   */
  LoadFromEnv(env: Record<string, unknown> = {}): void {
    const subscriptions = new Map<string, WebHookSubscription[]>();
    const envelopeVersion = ParseEnvEnvelopeVersion(env.HOOKS_ENVELOPE_VERSION);
    for (const [rawKey, value] of Object.entries(env)) {
      if (!rawKey.toUpperCase().startsWith(HOOK_KEY_PREFIX) || !value) {
        continue;
      }
      const key = rawKey.toUpperCase();
      for (const entry of String(value).split(",")) {
        const target = ParseTarget(entry);
        if (target) {
          this.Add(subscriptions, {
            key,
            target,
            source: "env",
            envelopeVersion,
          });
        }
      }
    }
    this.envSubscriptions = subscriptions;
    this.revision++;
  }

  /**
   * Replaces the event-subscriptions documents (ES1). Disabled ones are kept
   * for lookups (the relay cancels their pending deliveries) but never match.
   */
  SetSubscriptionDocuments(docs: EventSubscriptionDoc[] = []): void {
    const subscriptions = new Map<string, WebHookSubscription[]>();
    const byId = new Map<string, EventSubscriptionDoc>();
    for (const doc of docs) {
      if (!doc?.id || !doc.collectionSlug) {
        continue;
      }
      byId.set(String(doc.id), doc);
      if (!IsEnabled(doc)) {
        continue;
      }
      const target: WebHookTarget | undefined =
        doc.targetType === "rabbitmq"
          ? { type: "rabbitmq" }
          : doc.url
            ? { type: "http", url: doc.url }
            : undefined;
      if (!target) {
        continue;
      }
      for (const event of doc.events || []) {
        const key = BuildHookKey(
          doc.collectionSlug,
          event,
          doc.field || undefined,
        );
        const list = subscriptions.get(key) || [];
        list.push({
          key,
          target,
          source: "subscription",
          envelopeVersion: EnvelopeVersionOf(doc.envelopeVersion),
          subscriptionId: String(doc.id),
          subscriptionKey: doc.key,
          signing: Boolean(doc.signingEnabled),
        });
        subscriptions.set(key, list);
      }
    }
    this.apiSubscriptions = subscriptions;
    this.subscriptionDocs = byId;
    this.subscriptionsLoaded = true;
    this.revision++;
  }

  /** Replaces the pipelines (KI1). Only enabled ones that start on events match. */
  SetPipelines(docs: Pipeline[] = []): void {
    const subscriptions = new Map<string, WebHookSubscription[]>();
    const byId = new Map<string, Pipeline>();
    for (const doc of docs) {
      byId.set(String(doc.id), doc);
      for (const { key, operations } of PipelineEvents(doc)) {
        const list = subscriptions.get(key) || [];
        list.push({
          key,
          target: { type: "pipeline" },
          source: "pipeline",
          envelopeVersion: 2,
          subscriptionId: String(doc.id),
          operations,
          languages: doc.trigger.languages || [],
          ownChanges: doc.trigger.ownChanges === true,
        });
        subscriptions.set(key, list);
      }
    }
    this.pipelineSubscriptions = subscriptions;
    this.pipelineDocs = byId;
    this.pipelinesLoaded = true;
    this.revision++;
  }

  /** True once SetPipelines has run (the sync loaded them). */
  HasPipelines(): boolean {
    return this.pipelinesLoaded;
  }

  /** The pipeline with this id, enabled or not. */
  GetPipeline(id: string): Pipeline | undefined {
    return this.pipelineDocs.get(String(id));
  }

  /** True once SetSubscriptionDocuments has run (the sync loaded them). */
  HasSubscriptionDocuments(): boolean {
    return this.subscriptionsLoaded;
  }

  /** The event-subscriptions document with this id, enabled or not. */
  GetSubscriptionDocument(id: string): EventSubscriptionDoc | undefined {
    return this.subscriptionDocs.get(String(id));
  }

  /**
   * Active subscriptions for a key. Env first, with duplicates of the same
   * target removed; then every event-subscriptions and pipelines entry,
   * never merged with another one (each has its own delivery log).
   */
  Get(key: string): WebHookSubscription[] {
    const normalizedKey = key.toUpperCase();
    const result: WebHookSubscription[] = [];
    const seen = new Set<string>();
    for (const subscription of [
      ...(this.envSubscriptions.get(normalizedKey) || []),
    ]) {
      const identity = SubscriptionIdentity(subscription);
      if (seen.has(identity)) {
        continue;
      }
      seen.add(identity);
      result.push(subscription);
    }
    result.push(...(this.apiSubscriptions.get(normalizedKey) || []));
    result.push(...(this.pipelineSubscriptions.get(normalizedKey) || []));
    return result;
  }

  GetAll(): WebHookSubscription[] {
    const keys = new Set(
      Array.from(this.envSubscriptions.keys()).concat(
        Array.from(this.apiSubscriptions.keys()),
        Array.from(this.pipelineSubscriptions.keys()),
      ),
    );
    return Array.from(keys).flatMap((key) => this.Get(key));
  }

  /** Env subscriptions only (read-only view in the management API). */
  GetEnv(): WebHookSubscription[] {
    return Array.from(this.envSubscriptions.values()).flat();
  }

  GetRevision(): number {
    return this.revision;
  }

  private Add(
    map: Map<string, WebHookSubscription[]>,
    subscription: WebHookSubscription,
  ) {
    const list = map.get(subscription.key) || [];
    if (
      !list.some(
        (s) => SubscriptionIdentity(s) === SubscriptionIdentity(subscription),
      )
    ) {
      list.push(subscription);
    }
    map.set(subscription.key, list);
  }
}

/** Shared by the config, the dispatchers and the sync. */
export const webHookRegistry = new WebHookRegistry();

type Marked = { [DISPATCHER_MARKER]?: string };
type Dispatcher = ((args?: HookArgs) => Promise<undefined>) & Marked;
type HookArgs = {
  /** Core passes it to the hooks of collections and of fields. */
  collection?: Pick<CollectionConfig, "fields" | "slug"> | null;
  data?: unknown;
  doc?: unknown;
  originalDoc?: unknown;
  findMany?: boolean;
  previousDoc?: unknown;
  operation?: string;
  /** Used only for envelope v2 (origin, hops, correlation); never sent in v1. */
  req?: Parameters<typeof ResolveEventContext>[0]["req"];
  context?: unknown;
};

type V1EventData = {
  hook: { envKey: string; key: string; type: string };
  data?: unknown;
  doc?: unknown;
  originalDoc?: unknown;
  findMany?: boolean;
  previousDoc?: unknown;
  operation?: string;
};

/**
 * Attaches one dispatcher per collection hook and per top-level field hook.
 * Dispatchers look up the registry when they run, so they are attached
 * once, when the config is built, and never changed at runtime.
 */
export type WebHooksOptions = {
  /**
   * Whether core accepts hooks.afterError on collections. Mzinga core up to
   * 1.0.5 rejects it in the collection config schema, so the afterError
   * dispatcher is attached only when supported.
   */
  supportsCollectionAfterError?: boolean;
};

export class WebHooks {
  constructor(
    private readonly env: Record<string, unknown> = {},
    private readonly registry: WebHookRegistry = webHookRegistry,
    private readonly options: WebHooksOptions = {},
  ) {
    this.registry.LoadFromEnv(env);
    MZingaLogger.Instance?.debug(
      `[WEBHOOKS] Loaded ${this.registry.GetAll().length} subscription(s) from environment variables`,
    );
  }

  GetRegistry(): WebHookRegistry {
    return this.registry;
  }

  /** Attaches dispatchers to a collection and its top-level fields. Idempotent; mutates and returns the collection. */
  AttachToCollection<T extends CollectionConfig>(collection: T): T {
    const hooks = (collection.hooks = collection.hooks || {}) as Record<
      string,
      unknown
    >;
    for (const hookType of COLLECTION_LEVEL_HOOKS) {
      if (hookType === "afterError") {
        if (this.options.supportsCollectionAfterError) {
          hooks.afterError = this.WrapAfterError(
            hooks.afterError,
            this.CreateDispatcher(collection.slug, hookType),
          );
        }
        continue;
      }
      hooks[hookType] = this.AppendOnce(
        hooks[hookType],
        this.CreateDispatcher(collection.slug, hookType),
      );
    }
    collection.fields = this.AttachToFields(collection.slug, collection.fields);
    return collection;
  }

  /** Returns copies of the fields with field dispatchers attached; the original field objects are not modified. */
  AttachToFields(collectionSlug: string, fields: Field[] = []): Field[] {
    return fields.map((field) => {
      const fieldName = (field as FieldBase).name;
      if (field.type === "ui" || !fieldName) {
        return field;
      }
      const currentHooks = ((field as FieldBase).hooks || {}) as Record<
        string,
        unknown
      >;
      const hooks = { ...currentHooks };
      for (const hookType of FIELD_LEVEL_HOOKS) {
        hooks[hookType] = this.AppendOnce(
          currentHooks[hookType],
          this.CreateDispatcher(collectionSlug, hookType, fieldName),
        );
      }
      return { ...field, hooks } as Field;
    });
  }

  CreateDispatcher(
    collectionSlug: string,
    hookType: string,
    fieldName?: string,
  ): Dispatcher {
    const key = BuildHookKey(collectionSlug, hookType, fieldName);
    const eventKey = fieldName
      ? `${collectionSlug}.${fieldName}`
      : collectionSlug;
    const dispatch = async (args: HookArgs = {}): Promise<undefined> => {
      const active = this.registry.Get(key);
      if (!active.length) {
        return undefined;
      }
      const context = {
        ...ResolveEventContext(args),
        // Deleting a document removes all its languages.
        ...(hookType === "afterDelete" ? { locale: ALL_LOCALES } : {}),
      };
      const subscriptions = active.filter(
        (subscription) =>
          (!subscription.operations ||
            subscription.operations.includes(String(args.operation))) &&
          IsWanted(subscription, context),
      );
      if (!subscriptions.length) {
        return undefined;
      }
      // Bulk loads into read models can ask for no events (ingestion API).
      if (EventModeOf(args) === "none") {
        return undefined;
      }
      // The v1 payload: frozen in 1.x (decision EV1).
      const eventData: V1EventData = {
        hook: { envKey: key, key: eventKey, type: hookType },
        data: args.data,
        // `data` is what the caller sent; the others come from the database.
        doc: ForOthers(args.doc, args),
        originalDoc: ForOthers(args.originalDoc, args),
        findMany: args.findMany,
        previousDoc: ForOthers(args.previousDoc, args),
        operation: args.operation,
      };
      const v1 = subscriptions.filter((s) => s.envelopeVersion !== 2);
      const v2 = subscriptions.filter((s) => s.envelopeVersion === 2);
      const envelope = v2.length
        ? this.BuildV2Envelope(collectionSlug, key, eventData, context)
        : undefined;
      if (!Outbox.store || this.env.IS_BUILD_PROCESS) {
        // No outbox (build process, tests): direct delivery for both.
        await Promise.all([
          ...v1.map((subscription) => this.Deliver(subscription, eventData)),
          ...(envelope
            ? v2.map((subscription) => this.DeliverV2(subscription, envelope))
            : []),
        ]);
        return undefined;
      }
      // v2 always goes through the outbox; v1 too unless
      // HOOKS_V1_VIA_OUTBOX=false (direct, at most once, as in 1.x).
      const v1ViaOutbox = !IsFalse(this.env.HOOKS_V1_VIA_OUTBOX);
      await Promise.all([
        ...(v1ViaOutbox
          ? []
          : v1.map((subscription) => this.Deliver(subscription, eventData))),
        this.WriteOutbox({
          collectionSlug,
          key,
          eventData,
          envelope,
          subscriptions: [...(v1ViaOutbox ? v1 : []), ...(envelope ? v2 : [])],
          req: args.req,
        }),
      ]);
      // Webhooks never change the document or the hook result.
      return undefined;
    };
    return Object.assign(dispatch, { [DISPATCHER_MARKER]: key });
  }

  /**
   * The v2 envelope of one event, shared by all its v2 deliveries (one id).
   * Returns undefined when the hop limit is reached: v2 deliveries are then
   * skipped, v1 deliveries are not (decision EV1).
   */
  private BuildV2Envelope(
    collectionSlug: string,
    key: string,
    eventData: V1EventData,
    context: ResolvedEventContext,
  ): EventEnvelope | undefined {
    const maxHops = this.MaxHops();
    if (context.hops >= maxHops) {
      MZingaLogger.Instance?.warn(
        `[WEBHOOKS] ${key}: hop limit reached (hops ${context.hops}, max ${maxHops}, origin ${context.origin}). v2 deliveries skipped.`,
      );
      return undefined;
    }
    return BuildEnvelope({
      type: key,
      data: eventData,
      subject: EventSubject(collectionSlug, eventData),
      context,
      tenant: this.env.TENANT as string | undefined,
      environment: this.env.ENV as string | undefined,
    });
  }

  /**
   * Writes one outbox record for the event, in the hook's transaction when
   * there is one. The relay delivers it after the commit. Inside a
   * transaction a failed insert fails the change (an event is recorded if and
   * only if its change commits); outside one it is logged.
   */
  private async WriteOutbox(options: {
    collectionSlug: string;
    key: string;
    eventData: V1EventData;
    envelope?: EventEnvelope;
    subscriptions: WebHookSubscription[];
    req?: unknown;
  }): Promise<void> {
    const { collectionSlug, key, eventData, envelope, req } = options;
    const subscriptions = options.subscriptions.filter((subscription) => {
      if (subscription.target.type === "rabbitmq" && !this.env.RABBITMQ_URL) {
        MZingaLogger.Instance?.debug(
          `[RABBITMQHOOK] ${key}: RABBITMQ_URL not set. Skipping publishing event.`,
        );
        return false;
      }
      return true;
    });
    if (!subscriptions.length) {
      return;
    }
    const store = Outbox.store;
    const session = await TransactionSession<OutboxSession>(req);
    const createdAt = new Date();
    const destinations: OutboxDestination[] = subscriptions.map(
      (subscription, index) => ({
        index,
        target:
          subscription.target.type === "http"
            ? { type: "http", url: subscription.target.url }
            : { type: subscription.target.type },
        envelopeVersion: subscription.envelopeVersion,
        source: subscription.source,
        ...(subscription.subscriptionId
          ? { subscriptionId: subscription.subscriptionId }
          : {}),
        ...(subscription.subscriptionKey
          ? { subscriptionKey: subscription.subscriptionKey }
          : {}),
        status: "pending",
        attempts: 0,
        nextAttemptAt: createdAt,
      }),
    );
    const hasV1 = destinations.some((d) => d.envelopeVersion !== 2);
    try {
      await store.Insert(
        {
          eventId: envelope?.id ?? Ulid(createdAt.getTime()),
          type: key,
          subject: envelope?.subject ?? EventSubject(collectionSlug, eventData),
          ...(envelope ? { v2Body: JSON.stringify(envelope) } : {}),
          ...(hasV1 ? { v1Body: JSON.stringify(eventData) } : {}),
          destinations,
        },
        session,
      );
    } catch (error) {
      MZingaLogger.Instance?.error(
        `[OUTBOX] ${key}: could not record the event${
          session ? "; the change is rolled back" : ""
        }: ${error}`,
      );
      if (session) {
        throw error;
      }
    }
  }

  private MaxHops(): number {
    const value = Number(this.env.HOOKS_MAX_HOPS);
    return Number.isInteger(value) && value > 0 ? value : DEFAULT_MAX_HOPS;
  }

  private async DeliverV2(
    subscription: WebHookSubscription,
    envelope: EventEnvelope,
  ): Promise<void> {
    const key = envelope.type;
    if (subscription.target.type === "pipeline") {
      MZingaLogger.Instance?.warn(
        `[WEBHOOKS] ${key}: no outbox. Pipeline ${subscription.subscriptionId} doesn't get event ${envelope.id}.`,
      );
      return;
    }
    if (subscription.target.type === "rabbitmq") {
      if (!this.env.RABBITMQ_URL || this.env.IS_BUILD_PROCESS) {
        MZingaLogger.Instance?.debug(
          `[RABBITMQHOOK] ${key}: RABBITMQ_URL not set. Skipping publishing v2 event.`,
        );
        return;
      }
      if (!messageBusService.isConnected()) {
        MZingaLogger.Instance?.info(
          `[RABBITMQHOOK] ${key}: RabbitMQ connection is not established. Skipping publishing v2 event ${envelope.id}.`,
        );
        return;
      }
      try {
        await messageBusService.publishEnvelope(envelope);
      } catch (error) {
        MZingaLogger.Instance?.error(
          { err: error },
          `Failed to publish v2 event ${envelope.id} to RabbitMQ`,
        );
      }
      return;
    }
    const { url } = subscription.target;
    // Logged without query string or credentials, which may hold secrets.
    const target = SafeUrl(url);
    // Fire and forget, as v1; reliable delivery comes with the outbox.
    fetch(url, {
      method: "POST",
      headers: { "Content-Type": CLOUDEVENTS_CONTENT_TYPE },
      body: JSON.stringify(envelope),
    })
      .then((response) => {
        if (!response.ok) {
          MZingaLogger.Instance?.info(
            `[URLHOOK] v2 event ${envelope.id} to ${target} (key: ${key}) failed: ${response.status}=${response.statusText}`,
          );
          return;
        }
        MZingaLogger.Instance?.debug(
          `[URLHOOK] v2 event ${envelope.id} to ${target} (key: ${key}) delivered`,
        );
      })
      .catch((e) => {
        MZingaLogger.Instance?.info(
          `[URLHOOK] v2 event ${envelope.id} to ${target} (key: ${key}) failed: ${e.message}`,
        );
      });
  }

  private async Deliver(
    subscription: WebHookSubscription,
    eventData: { hook: { envKey: string } },
  ): Promise<void> {
    const key = eventData.hook.envKey;
    if (subscription.target.type === "rabbitmq") {
      if (!this.env.RABBITMQ_URL || this.env.IS_BUILD_PROCESS) {
        MZingaLogger.Instance?.debug(
          `[RABBITMQHOOK] ${key}: RABBITMQ_URL not set. Skipping publishing event.`,
        );
        return;
      }
      if (!messageBusService.isConnected()) {
        MZingaLogger.Instance?.info(
          `[RABBITMQHOOK] ${key}: RabbitMQ connection is not established. Skipping publishing event.`,
        );
        return;
      }
      try {
        MZingaLogger.Instance?.debug(
          `[RABBITMQHOOK] ${key}: ${JSON.stringify(eventData)}`,
        );
        await messageBusService.publishEvent({ type: key, data: eventData });
      } catch (error) {
        MZingaLogger.Instance?.error(
          { err: error },
          `Failed to publish event to RabbitMQ`,
        );
      }
      return;
    }
    if (subscription.target.type !== "http") {
      return;
    }
    const { url } = subscription.target;
    // Fire and forget, as before; reliable delivery comes with the outbox.
    fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify(eventData),
    })
      .then((response) => {
        if (!response.ok) {
          MZingaLogger.Instance?.info(
            `[URLHOOK] There was an error requesting: ${SafeUrl(url)} (key: ${key}) ${response.status}=${response.statusText}`,
          );
          return;
        }
        MZingaLogger.Instance?.debug(
          `[URLHOOK] ${SafeUrl(url)} (key: ${key}): ${JSON.stringify(eventData)}`,
        );
      })
      .catch((e) => {
        MZingaLogger.Instance?.info(
          `[URLHOOK] There was an error requesting: ${SafeUrl(url)} (key: ${key}) ${e.message}`,
        );
      });
  }

  private AppendOnce(current: unknown, dispatcher: Dispatcher): unknown[] {
    const list = ([] as unknown[]).concat(current || []);
    if (
      list.some(
        (fn) =>
          (fn as Marked)?.[DISPATCHER_MARKER] === dispatcher[DISPATCHER_MARKER],
      )
    ) {
      return list;
    }
    return [...list, dispatcher];
  }

  /**
   * afterError is a single function in core, not an array: wrap the existing
   * one, keep its result (core uses it as the error response) and notify after it.
   */
  private WrapAfterError(current: unknown, dispatcher: Dispatcher): unknown {
    if (
      (current as Marked)?.[DISPATCHER_MARKER] === dispatcher[DISPATCHER_MARKER]
    ) {
      return current;
    }
    const original =
      typeof current === "function"
        ? (current as (...args: unknown[]) => unknown)
        : undefined;
    const wrapped = async (
      err: Error,
      response: unknown,
      ...rest: unknown[]
    ): Promise<unknown> => {
      const result = original
        ? await original(err, response, ...rest)
        : undefined;
      // Core calls afterError(err, response, req.context, collectionConfig).
      await dispatcher({
        data: { error: { name: err?.name, message: err?.message } },
        context: rest[0],
      });
      return result;
    };
    return Object.assign(wrapped, {
      [DISPATCHER_MARKER]: dispatcher[DISPATCHER_MARKER],
    });
  }
}
