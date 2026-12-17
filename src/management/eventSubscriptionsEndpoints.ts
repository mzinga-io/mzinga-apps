import type { Response } from "express";
import {
  AUDIT_ACTION_CONTEXT,
  AUDIT_DETAILS_CONTEXT,
  RecordAudit,
} from "../audit/AuditLog";
import type { Endpoint } from "mzinga/config";
import type { FieldBase } from "mzinga/dist/fields/config/types";
import type { PayloadRequest } from "mzinga/types";
import {
  EVENT_SUBSCRIPTIONS_SLUG,
  FromResource,
  RESPONSE_EXTRAS_CONTEXT,
  SECRET_WRITE_CONTEXT,
  SafeUrl,
  TEST_EVENT_TYPE,
  ToResource,
} from "../events/subscriptions/SubscriptionModel";
import type {
  EventSubscriptionDoc,
  EventSubscriptionResource,
} from "../events/subscriptions/SubscriptionModel";
import {
  COLLECTION_LEVEL_HOOKS,
  FIELD_LEVEL_HOOKS,
  webHookRegistry,
} from "../hooks/WebHooks";
import { CollectionCatalog } from "../utils/CollectionCatalog";
import { BuildEnvelope } from "../events/envelope";
import { Outbox } from "../events/outbox/OutboxStore";
import { RotateSecrets, SecretKeys } from "../events/subscriptions/Signing";
import {
  CheckIfMatch,
  ETagOf,
  Fail,
  IntParam,
  MANAGEMENT_PREFIX,
  RequireAdmin,
  SendError,
  StringParam,
} from "./ManagementApi";

const BASE = `${MANAGEMENT_PREFIX}/event-subscriptions`;

/** Fields a client may send; anything else is rejected so typos don't pass silently. */
const WRITABLE = [
  "key",
  "description",
  "enabled",
  "collection",
  "field",
  "events",
  "target",
  "envelopeVersion",
  "signing",
];
/** Read-only fields a client may send back unchanged (e.g. from a GET). */
const IGNORED = ["id", "source", "managedBy", "createdAt", "updatedAt"];

/** Values a full replace (PUT) uses for omitted fields. */
const REPLACE_DEFAULTS: Partial<EventSubscriptionResource> = {
  description: null,
  enabled: true,
  field: null,
  envelopeVersion: 2,
  signing: { enabled: false, secretVersion: null, rotatedAt: null },
};

type Body = Record<string, unknown>;

/**
 * One context object per request, shared by its Local API calls: the Local
 * API uses it as `req.context`, so hooks can leave values for the response.
 */
const contexts = new WeakMap<PayloadRequest, Body>();
const ContextOf = (req: PayloadRequest): Body => {
  let context = contexts.get(req);
  if (!context) {
    context = { ...(req.context || {}) };
    contexts.set(req, context);
  }
  return context;
};

const local = (req: PayloadRequest) => ({
  user: req.user,
  overrideAccess: false,
  depth: 0,
  context: ContextOf(req),
});

const ParseBody = (req: PayloadRequest, res: Response): Body | null => {
  const body = req.body as unknown;
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    Fail(res, 400, "invalid", "The body must be a JSON object");
    return null;
  }
  const unknown = Object.keys(body).filter(
    (k) => !WRITABLE.includes(k) && !IGNORED.includes(k),
  );
  if (unknown.length) {
    Fail(
      res,
      400,
      "invalid",
      `Unknown field(s): ${unknown.join(", ")}`,
      unknown[0],
    );
    return null;
  }
  const target = (body as Body).target as Body | undefined;
  if (
    target !== undefined &&
    (!target ||
      typeof target !== "object" ||
      (target.type !== "http" && target.type !== "rabbitmq"))
  ) {
    Fail(
      res,
      400,
      "invalid",
      'target.type must be "http" or "rabbitmq"',
      "target",
    );
    return null;
  }
  const version = (body as Body).envelopeVersion;
  if (version !== undefined && version !== 1 && version !== 2) {
    Fail(
      res,
      400,
      "invalid",
      "envelopeVersion must be 1 or 2",
      "envelopeVersion",
    );
    return null;
  }
  return body as Body;
};

const Send = (
  res: Response,
  status: number,
  doc: EventSubscriptionDoc,
  extra: Body = {},
) => {
  res.set("ETag", ETagOf(doc));
  res.status(status).json({ ...ToResource(doc), ...extra });
};

const FindById = async (req: PayloadRequest, id: string) => {
  try {
    return (await req.payload.findByID({
      collection: EVENT_SUBSCRIPTIONS_SLUG,
      id,
      ...local(req),
    })) as unknown as EventSubscriptionDoc;
  } catch (error) {
    if ((error as { status?: number })?.status === 404) return null;
    // An id that isn't an ObjectId is "not found" for the client.
    if ((error as Error)?.name === "CastError") return null;
    throw error;
  }
};

const FindByKey = async (req: PayloadRequest, key: string) => {
  const result = await req.payload.find({
    collection: EVENT_SUBSCRIPTIONS_SLUG,
    where: { key: { equals: key } },
    limit: 1,
    ...local(req),
  });
  return (result.docs[0] as unknown as EventSubscriptionDoc) || null;
};

/** Env subscriptions (HOOKSURL_*), read-only, without query strings or credentials. */
const EnvResources = () => {
  const counters = new Map<string, number>();
  return webHookRegistry.GetEnv().map((s) => {
    const n = (counters.get(s.key) || 0) + 1;
    counters.set(s.key, n);
    return {
      id: `env:${s.key}:${n}`,
      key: null,
      source: "env" as const,
      hookKey: s.key,
      enabled: true,
      target:
        s.target.type === "http"
          ? { type: "http", url: SafeUrl(s.target.url) }
          : { type: "rabbitmq" },
      envelopeVersion: s.envelopeVersion,
    };
  });
};

export const listEventSubscriptions = async (
  req: PayloadRequest,
  res: Response,
) => {
  if (!RequireAdmin(req, res)) return;
  try {
    const source = StringParam(req.query?.source) || "api";
    if (!["api", "env", "all"].includes(source)) {
      Fail(res, 400, "invalid", "source must be api, env or all", "source");
      return;
    }
    const limit = IntParam(req.query?.limit, 50, 1, 200);
    const page = IntParam(req.query?.page, 1, 1, 100_000);
    const collection = StringParam(req.query?.collection);
    const event = StringParam(req.query?.event);
    const enabled = StringParam(req.query?.enabled);
    const where: Record<string, unknown> = {};
    if (collection) where.collectionSlug = { equals: collection };
    if (event) where.events = { in: [event] };
    if (enabled === "true" || enabled === "false") {
      where.enabled =
        enabled === "true" ? { not_equals: false } : { equals: false };
    }
    const result =
      source === "env"
        ? null
        : await req.payload.find({
            collection: EVENT_SUBSCRIPTIONS_SLUG,
            where,
            limit,
            page,
            sort: "key",
            ...local(req),
          });
    const docs = (result?.docs || []).map((d) =>
      ToResource(d as unknown as EventSubscriptionDoc),
    );
    res.status(200).json({
      docs,
      ...(source !== "api" ? { env: EnvResources() } : {}),
      totalDocs: result?.totalDocs ?? 0,
      page,
      limit,
      hasNextPage: Boolean(result?.hasNextPage),
    });
  } catch (error) {
    SendError(req, res, error);
  }
};

export const getEventSubscription = async (
  req: PayloadRequest,
  res: Response,
) => {
  if (!RequireAdmin(req, res)) return;
  try {
    const doc = await FindById(req, String(req.params.id));
    if (!doc) {
      Fail(res, 404, "not_found", "Subscription not found");
      return;
    }
    Send(res, 200, doc);
  } catch (error) {
    SendError(req, res, error);
  }
};

export const createEventSubscription = async (
  req: PayloadRequest,
  res: Response,
) => {
  if (!RequireAdmin(req, res)) return;
  const body = ParseBody(req, res);
  if (!body) return;
  try {
    const doc = (await req.payload.create({
      collection: EVENT_SUBSCRIPTIONS_SLUG,
      data: FromResource({ ...REPLACE_DEFAULTS, ...body }),
      ...local(req),
    })) as unknown as EventSubscriptionDoc;
    Send(res, 201, doc, CreatedExtras(req));
  } catch (error) {
    SendError(req, res, error);
  }
};

export const putEventSubscriptionByKey = async (
  req: PayloadRequest,
  res: Response,
) => {
  if (!RequireAdmin(req, res)) return;
  const body = ParseBody(req, res);
  if (!body) return;
  const key = String(req.params.key);
  if (body.key !== undefined && body.key !== key) {
    Fail(res, 400, "invalid", "key in the body differs from the URL", "key");
    return;
  }
  try {
    const existing = await FindByKey(req, key);
    if (!CheckIfMatch(req, res, existing)) return;
    const data = FromResource({ ...REPLACE_DEFAULTS, ...body, key });
    if (!existing) {
      const doc = (await req.payload.create({
        collection: EVENT_SUBSCRIPTIONS_SLUG,
        data,
        ...local(req),
      })) as unknown as EventSubscriptionDoc;
      Send(res, 201, doc, CreatedExtras(req));
      return;
    }
    const doc = (await req.payload.update({
      collection: EVENT_SUBSCRIPTIONS_SLUG,
      id: existing.id,
      data,
      ...local(req),
    })) as unknown as EventSubscriptionDoc;
    Send(res, 200, doc, CreatedExtras(req));
  } catch (error) {
    SendError(req, res, error);
  }
};

export const patchEventSubscription = async (
  req: PayloadRequest,
  res: Response,
) => {
  if (!RequireAdmin(req, res)) return;
  const body = ParseBody(req, res);
  if (!body) return;
  try {
    const existing = await FindById(req, String(req.params.id));
    if (!existing) {
      Fail(res, 404, "not_found", "Subscription not found");
      return;
    }
    if (!CheckIfMatch(req, res, existing)) return;
    const doc = (await req.payload.update({
      collection: EVENT_SUBSCRIPTIONS_SLUG,
      id: existing.id,
      data: FromResource(body),
      ...local(req),
    })) as unknown as EventSubscriptionDoc;
    Send(res, 200, doc, CreatedExtras(req));
  } catch (error) {
    SendError(req, res, error);
  }
};

export const deleteEventSubscription = async (
  req: PayloadRequest,
  res: Response,
) => {
  if (!RequireAdmin(req, res)) return;
  try {
    const existing = await FindById(req, String(req.params.id));
    if (!existing) {
      Fail(res, 404, "not_found", "Subscription not found");
      return;
    }
    if (!CheckIfMatch(req, res, existing)) return;
    await req.payload.delete({
      collection: EVENT_SUBSCRIPTIONS_SLUG,
      id: existing.id,
      ...local(req),
    });
    res.status(204).end();
  } catch (error) {
    SendError(req, res, error);
  }
};

const CreatedExtras = (req: PayloadRequest): Body =>
  (ContextOf(req)[RESPONSE_EXTRAS_CONTEXT] as Body) || {};

const MAX_GRACE_SECONDS = 7 * 24 * 3600;
const DEFAULT_GRACE_SECONDS = 24 * 3600;

/**
 * POST /event-subscriptions/:id/rotate-secret: new signing secret, returned
 * once; the previous one also signs for `graceSeconds` (default 24 h).
 */
export const rotateSecret = async (req: PayloadRequest, res: Response) => {
  if (!RequireAdmin(req, res)) return;
  const body = (req.body || {}) as { graceSeconds?: unknown };
  const grace =
    body.graceSeconds === undefined
      ? DEFAULT_GRACE_SECONDS
      : Number(body.graceSeconds);
  if (!Number.isInteger(grace) || grace < 0 || grace > MAX_GRACE_SECONDS) {
    Fail(
      res,
      400,
      "invalid",
      `graceSeconds must be an integer from 0 to ${MAX_GRACE_SECONDS}`,
      "graceSeconds",
    );
    return;
  }
  try {
    const existing = (await req.payload
      .findByID({
        collection: EVENT_SUBSCRIPTIONS_SLUG,
        id: String(req.params.id),
        showHiddenFields: true,
        ...local(req),
      })
      .catch((error) => {
        if ((error as { status?: number })?.status === 404) return null;
        if ((error as Error)?.name === "CastError") return null;
        throw error;
      })) as unknown as EventSubscriptionDoc | null;
    if (!existing) {
      Fail(res, 404, "not_found", "Subscription not found");
      return;
    }
    if (!CheckIfMatch(req, res, existing)) return;
    if (!existing.signingEnabled) {
      Fail(
        res,
        409,
        "conflict",
        "Signing is not enabled on this subscription",
        "signing.enabled",
      );
      return;
    }
    const now = new Date();
    const version = (existing.secretVersion || 0) + 1;
    const { secret, secrets } = RotateSecrets(
      existing.signingSecrets,
      version,
      SecretKeys(process.env),
      now,
      grace,
    );
    const context = ContextOf(req);
    context[SECRET_WRITE_CONTEXT] = true;
    context[AUDIT_ACTION_CONTEXT] = "rotate-secret";
    context[AUDIT_DETAILS_CONTEXT] = {
      secretVersion: version,
      graceSeconds: grace,
    };
    const doc = (await req.payload.update({
      collection: EVENT_SUBSCRIPTIONS_SLUG,
      id: existing.id,
      data: {
        signingSecrets: secrets,
        secretVersion: version,
        rotatedAt: now.toISOString(),
      },
      ...local(req),
    })) as unknown as EventSubscriptionDoc;
    delete context[SECRET_WRITE_CONTEXT];
    delete context[AUDIT_ACTION_CONTEXT];
    delete context[AUDIT_DETAILS_CONTEXT];
    req.payload.logger?.info(
      `[MANAGEMENT] Signing secret of subscription ${existing.id} rotated to version ${version} by ${req.user?.collection}:${req.user?.id}`,
    );
    Send(res, 200, doc, { secret });
  } catch (error) {
    SendError(req, res, error);
  }
};

/**
 * POST /event-subscriptions/:id/test: a `mzinga.test` event for this
 * subscription only, through the outbox. Not for v1 RabbitMQ subscriptions:
 * their exchange is shared by every v1 consumer.
 */
export const sendTestEvent = async (req: PayloadRequest, res: Response) => {
  if (!RequireAdmin(req, res)) return;
  if (!Outbox.store) {
    Fail(res, 503, "unavailable", "The outbox is not running on this instance");
    return;
  }
  try {
    const doc = await FindById(req, String(req.params.id));
    if (!doc) {
      Fail(res, 404, "not_found", "Subscription not found");
      return;
    }
    const resource = ToResource(doc);
    if (resource.target.type === "rabbitmq" && resource.envelopeVersion === 1) {
      Fail(
        res,
        409,
        "conflict",
        "Test events are not sent to v1 RabbitMQ subscriptions: every v1 consumer would receive them",
      );
      return;
    }
    const data = {
      test: true,
      subscription: { id: resource.id, key: resource.key },
      message: "Test event from Mzinga",
    };
    const envelope = BuildEnvelope({
      type: TEST_EVENT_TYPE,
      data,
      subject: `${EVENT_SUBSCRIPTIONS_SLUG}/${resource.id}`,
      context: {
        origin: `${req.user?.collection === "api-clients" ? "apiclient" : "user"}:${req.user?.id}`,
        hops: 0,
      },
      tenant: process.env.TENANT,
      environment: process.env.ENV,
    });
    await Outbox.store.Insert({
      eventId: envelope.id,
      type: TEST_EVENT_TYPE,
      subject: envelope.subject,
      ...(resource.envelopeVersion === 2
        ? { v2Body: JSON.stringify(envelope) }
        : {
            v1Body: JSON.stringify({
              hook: {
                envKey: TEST_EVENT_TYPE,
                key: doc.collectionSlug,
                type: "test",
              },
              data,
            }),
          }),
      destinations: [
        {
          index: 0,
          target:
            resource.target.type === "http"
              ? { type: "http", url: resource.target.url }
              : { type: "rabbitmq" },
          envelopeVersion: resource.envelopeVersion,
          source: "subscription",
          subscriptionId: resource.id,
          subscriptionKey: resource.key,
          status: "pending",
          attempts: 0,
          nextAttemptAt: new Date(),
        },
      ],
    });
    await RecordAudit(
      req.payload,
      {
        action: "send-test-event",
        collection: EVENT_SUBSCRIPTIONS_SLUG,
        documentId: resource.id,
        details: { eventId: envelope.id },
      },
      { user: req.user as any, context: req.context },
    );
    res.status(202).json({ eventId: envelope.id });
  } catch (error) {
    SendError(req, res, error);
  }
};

/** What can be subscribed to: every collection with its hooks and top-level fields. */
export const getEventTypes = async (req: PayloadRequest, res: Response) => {
  if (!RequireAdmin(req, res)) return;
  const collections = (req.payload.config.collections || []).map((c) => ({
    slug: c.slug,
    kind: CollectionCatalog.KindOf(c.slug),
    events: COLLECTION_LEVEL_HOOKS,
    fields: (c.fields || [])
      .map((f) => (f as FieldBase).name)
      .filter((name): name is string => Boolean(name)),
    fieldEvents: FIELD_LEVEL_HOOKS,
  }));
  res.status(200).json({ collections });
};

export const eventSubscriptionsEndpoints: Endpoint[] = [
  { path: BASE, method: "get", handler: listEventSubscriptions },
  { path: BASE, method: "post", handler: createEventSubscription },
  {
    path: `${BASE}/by-key/:key`,
    method: "put",
    handler: putEventSubscriptionByKey,
  },
  { path: `${BASE}/:id/rotate-secret`, method: "post", handler: rotateSecret },
  { path: `${BASE}/:id/test`, method: "post", handler: sendTestEvent },
  { path: `${BASE}/:id`, method: "get", handler: getEventSubscription },
  { path: `${BASE}/:id`, method: "patch", handler: patchEventSubscription },
  { path: `${BASE}/:id`, method: "delete", handler: deleteEventSubscription },
  {
    path: `${MANAGEMENT_PREFIX}/event-types`,
    method: "get",
    handler: getEventTypes,
  },
] as unknown as Endpoint[];
