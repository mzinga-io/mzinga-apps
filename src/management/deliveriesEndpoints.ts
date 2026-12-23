import type { Response } from "express";
import { RecordAudit } from "../audit/AuditLog";
import type { Endpoint } from "mzinga/config";
import type { PayloadRequest } from "mzinga/types";
import { Outbox } from "../events/outbox/OutboxStore";
import type {
  OutboxDestination,
  OutboxRecord,
  OutboxStore,
} from "../events/outbox/OutboxStore";
import {
  EVENT_SUBSCRIPTIONS_SLUG,
  SafeUrl,
} from "../events/subscriptions/SubscriptionModel";
import { MZingaLogger } from "../utils/MZingaLogger";
import {
  Fail,
  IntParam,
  MANAGEMENT_PREFIX,
  RequireAdmin,
  SendError,
  StringParam,
} from "./ManagementApi";

/**
 * Delivery log and replay (Phase 2 F9, design §5), read from the outbox.
 * Delivered payloads are not listed: they can hold personal data.
 */
const STATUSES = ["pending", "delivered", "dead", "cancelled"];

const Store = (res: Response): OutboxStore | null => {
  if (!Outbox.store) {
    Fail(res, 503, "unavailable", "The outbox is not running on this instance");
    return null;
  }
  return Outbox.store;
};

const DateParam = (
  res: Response,
  value: unknown,
  name: string,
): Date | undefined | null => {
  const text = StringParam(value);
  if (!text) return undefined;
  const date = new Date(text);
  if (Number.isNaN(date.getTime())) {
    Fail(res, 400, "invalid", `${name} must be an ISO 8601 date`, name);
    return null;
  }
  return date;
};

const StatusParam = (
  res: Response,
  value: unknown,
): string | undefined | null => {
  const status = StringParam(value);
  if (status && !STATUSES.includes(status)) {
    Fail(
      res,
      400,
      "invalid",
      `status must be one of ${STATUSES.join(", ")}`,
      "status",
    );
    return null;
  }
  return status;
};

const iso = (value?: Date | string) =>
  value ? new Date(value).toISOString() : null;

export const DestinationView = (d: OutboxDestination) => ({
  index: d.index,
  subscriptionId: d.subscriptionId ?? null,
  subscriptionKey: d.subscriptionKey ?? null,
  source: d.source,
  target:
    d.target.type === "http"
      ? { type: "http", url: SafeUrl(d.target.url) }
      : { type: d.target.type },
  envelopeVersion: d.envelopeVersion,
  status: d.status,
  attempts: d.attempts,
  lastStatusCode: d.lastStatusCode ?? null,
  lastError: d.lastError ?? null,
  lastLatencyMs: d.lastLatencyMs ?? null,
  nextAttemptAt: d.status === "pending" ? iso(d.nextAttemptAt) : null,
  deliveredAt: iso(d.deliveredAt),
});

export const RecordView = (r: OutboxRecord) => ({
  eventId: r.eventId,
  type: r.type,
  subject: r.subject ?? null,
  status: r.status,
  createdAt: iso(r.createdAt),
  destinations: r.destinations.map(DestinationView),
});

const Page = (
  res: Response,
  records: OutboxRecord[],
  limit: number,
  view: (r: OutboxRecord) => unknown,
) => {
  res.status(200).json({
    docs: records.map(view),
    limit,
    nextCursor:
      records.length === limit ? records[records.length - 1].eventId : null,
  });
};

const ListParams = (req: PayloadRequest, res: Response) => {
  const status = StatusParam(res, req.query?.status);
  if (status === null) return null;
  const since = DateParam(res, req.query?.since, "since");
  if (since === null) return null;
  const until = DateParam(res, req.query?.until, "until");
  if (until === null) return null;
  return {
    status,
    since,
    until,
    cursor: StringParam(req.query?.cursor),
    limit: IntParam(req.query?.limit, 50, 1, 200),
  };
};

const SubscriptionExists = async (req: PayloadRequest, id: string) => {
  const result = await req.payload.find({
    collection: EVENT_SUBSCRIPTIONS_SLUG,
    where: { id: { equals: id } },
    limit: 1,
    depth: 0,
    user: req.user,
    overrideAccess: false,
  });
  return result.docs.length > 0;
};

export const listSubscriptionDeliveries = async (
  req: PayloadRequest,
  res: Response,
) => {
  if (!RequireAdmin(req, res)) return;
  const store = Store(res);
  if (!store) return;
  const params = ListParams(req, res);
  if (!params) return;
  const id = String(req.params.id);
  try {
    // The log outlives a deleted subscription: only an unknown id that never
    // delivered anything is a 404.
    const records = await store.List(
      { ...params, subscriptionId: id },
      params.limit,
    );
    if (
      !records.length &&
      !params.cursor &&
      !(await SubscriptionExists(req, id))
    ) {
      Fail(res, 404, "not_found", "Subscription not found");
      return;
    }
    Page(res, records, params.limit, (r) => {
      const destination = r.destinations.find((d) => d.subscriptionId === id);
      return {
        eventId: r.eventId,
        type: r.type,
        subject: r.subject ?? null,
        createdAt: iso(r.createdAt),
        ...(destination ? DestinationView(destination) : {}),
      };
    });
  } catch (error) {
    SendError(req, res, error);
  }
};

export const listDeliveries = async (req: PayloadRequest, res: Response) => {
  if (!RequireAdmin(req, res)) return;
  const store = Store(res);
  if (!store) return;
  const params = ListParams(req, res);
  if (!params) return;
  try {
    const records = await store.List(
      { ...params, collection: StringParam(req.query?.collection) },
      params.limit,
    );
    Page(res, records, params.limit, RecordView);
  } catch (error) {
    SendError(req, res, error);
  }
};

export const getDeliveryStats = async (req: PayloadRequest, res: Response) => {
  if (!RequireAdmin(req, res)) return;
  const store = Store(res);
  if (!store) return;
  try {
    res.status(200).json(await store.Stats());
  } catch (error) {
    SendError(req, res, error);
  }
};

export const getDelivery = async (req: PayloadRequest, res: Response) => {
  if (!RequireAdmin(req, res)) return;
  const store = Store(res);
  if (!store) return;
  try {
    const record = await store.Get(String(req.params.eventId));
    if (!record) {
      Fail(res, 404, "not_found", "Event not found");
      return;
    }
    const includeBody = StringParam(req.query?.include) === "body";
    if (includeBody) {
      // Bodies can hold personal data: every read is recorded.
      MZingaLogger.Instance?.info(
        `[MANAGEMENT] Event ${record.eventId} body read by ${req.user?.collection}:${req.user?.id}`,
      );
      await RecordAudit(
        req.payload,
        { action: "read-delivery-body", details: { eventId: record.eventId } },
        { user: req.user as any, context: req.context },
      );
    }
    res.status(200).json({
      ...RecordView(record),
      ...(includeBody
        ? {
            body: {
              ...(record.v2Body ? { v2: JSON.parse(record.v2Body) } : {}),
              ...(record.v1Body ? { v1: JSON.parse(record.v1Body) } : {}),
            },
          }
        : {}),
    });
  } catch (error) {
    SendError(req, res, error);
  }
};

export const replayDelivery = async (req: PayloadRequest, res: Response) => {
  if (!RequireAdmin(req, res)) return;
  const store = Store(res);
  if (!store) return;
  try {
    const eventId = String(req.params.eventId);
    if (!(await store.Get(eventId))) {
      Fail(res, 404, "not_found", "Event not found");
      return;
    }
    const replayed = await store.Replay(eventId, {
      all: StringParam(req.query?.all) === "true",
    });
    MZingaLogger.Instance?.info(
      `[MANAGEMENT] Event ${eventId}: ${replayed} destination(s) replayed by ${req.user?.collection}:${req.user?.id}`,
    );
    await RecordAudit(
      req.payload,
      { action: "replay-delivery", details: { eventId, replayed } },
      { user: req.user as any, context: req.context },
    );
    res.status(200).json({ eventId, replayed });
  } catch (error) {
    SendError(req, res, error);
  }
};

export const replaySubscriptionDeliveries = async (
  req: PayloadRequest,
  res: Response,
) => {
  if (!RequireAdmin(req, res)) return;
  const store = Store(res);
  if (!store) return;
  const body = (req.body || {}) as { since?: unknown; until?: unknown };
  const since = DateParam(res, body.since, "since");
  if (since === null) return;
  const until = DateParam(res, body.until, "until");
  if (until === null) return;
  const id = String(req.params.id);
  try {
    if (!(await SubscriptionExists(req, id))) {
      Fail(res, 404, "not_found", "Subscription not found");
      return;
    }
    const replayed = await store.ReplayForSubscription(id, { since, until });
    MZingaLogger.Instance?.info(
      `[MANAGEMENT] Subscription ${id}: ${replayed} dead deliveries replayed by ${req.user?.collection}:${req.user?.id}`,
    );
    await RecordAudit(
      req.payload,
      {
        action: "replay-deliveries",
        collection: "event-subscriptions",
        documentId: id,
        details: {
          replayed,
          ...(since ? { since } : {}),
          ...(until ? { until } : {}),
        },
      },
      { user: req.user as any, context: req.context },
    );
    res.status(200).json({ subscriptionId: id, replayed });
  } catch (error) {
    SendError(req, res, error);
  }
};

const SUBSCRIPTIONS = `${MANAGEMENT_PREFIX}/event-subscriptions`;
const DELIVERIES = `${MANAGEMENT_PREFIX}/deliveries`;

export const deliveriesEndpoints: Endpoint[] = [
  {
    path: `${SUBSCRIPTIONS}/:id/deliveries`,
    method: "get",
    handler: listSubscriptionDeliveries,
  },
  {
    path: `${SUBSCRIPTIONS}/:id/deliveries/replay`,
    method: "post",
    handler: replaySubscriptionDeliveries,
  },
  { path: DELIVERIES, method: "get", handler: listDeliveries },
  // Before /:eventId, so "stats" isn't read as an event id.
  { path: `${DELIVERIES}/stats`, method: "get", handler: getDeliveryStats },
  { path: `${DELIVERIES}/:eventId`, method: "get", handler: getDelivery },
  {
    path: `${DELIVERIES}/:eventId/replay`,
    method: "post",
    handler: replayDelivery,
  },
] as unknown as Endpoint[];
