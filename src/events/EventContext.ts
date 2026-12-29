import { trace } from "@opentelemetry/api";
import type { NextFunction, Request, Response } from "express";

/** Key in `req.context` (and in the Local API `context` option). */
export const EVENT_CONTEXT_KEY = "mzingaEvent";

/**
 * Key in the Local API `context` that controls events for a write:
 * "none" skips every delivery (v1 and v2). Set only by the ingestion API, and
 * only on read-model collections (decision EV1).
 */
export const EVENT_MODE_KEY = "mzingaEventMode";
export type EventMode = "perRecord" | "none";

export const EventModeOf = (args: {
  context?: unknown;
  req?: { context?: unknown };
}): EventMode | undefined =>
  [args.context, args.req?.context]
    .map((c) => (c as Record<string, unknown>)?.[EVENT_MODE_KEY])
    .find(Boolean) as EventMode | undefined;

export const EventHeaders = {
  Origin: "x-mzinga-origin",
  Hops: "x-mzinga-hops",
  CorrelationId: "x-correlation-id",
};

/**
 * Event context of a request or a Local API call.
 * - `requestedOrigin` comes from the `X-Mzinga-Origin` header: it is not
 *   trusted and is used only for `integration` API clients.
 * - `origin` is set by server code through the Local API `context` option and
 *   is trusted as is.
 */
export type EventRequestContext = {
  requestedOrigin?: string;
  origin?: string;
  hops?: number;
  correlationId?: string;
};

export type ResolvedEventContext = {
  origin: string;
  hops: number;
  correlationId?: string;
  /** Language of the request; ALL_LOCALES for every language. */
  locale?: string;
};

/** The write concerns every language. */
export const ALL_LOCALES = "all";

const TOKEN = /^[A-Za-z0-9._:/@-]{1,128}$/;
const MAX_HOPS_HEADER = 1000;
const INTEGRATION_ROLE = "integration";
const API_CLIENTS = "api-clients";

const headerValue = (value: unknown): string | undefined => {
  const raw = Array.isArray(value) ? value[0] : value;
  if (typeof raw !== "string") {
    return undefined;
  }
  const trimmed = raw.trim();
  return TOKEN.test(trimmed) ? trimmed : undefined;
};

/** Reads the event headers; invalid values are ignored. */
export const ParseEventHeaders = (
  headers: Record<string, unknown> = {},
): EventRequestContext => {
  const context: EventRequestContext = {};
  const origin = headerValue(headers[EventHeaders.Origin]);
  if (origin) {
    context.requestedOrigin = origin;
  }
  const hops = Number(headerValue(headers[EventHeaders.Hops]));
  if (Number.isInteger(hops) && hops >= 0 && hops <= MAX_HOPS_HEADER) {
    context.hops = hops;
  }
  const correlationId = headerValue(headers[EventHeaders.CorrelationId]);
  if (correlationId) {
    context.correlationId = correlationId;
  }
  return context;
};

/** Express pre-middleware: core has already created `req.context`. */
export const EventContextMiddleware = (
  req: Request,
  _res: Response,
  next: NextFunction,
): void => {
  const request = req as Request & { context?: Record<string, unknown> };
  request.context = request.context || {};
  request.context[EVENT_CONTEXT_KEY] = ParseEventHeaders(req.headers);
  next();
};

type Caller = {
  id?: string | number;
  name?: string;
  collection?: string;
  _strategy?: string;
  roles?: unknown[];
};

const roleIds = (roles: unknown[] = []): string[] =>
  roles
    .map((role) =>
      typeof role === "string"
        ? role
        : (role as { id?: string } | null)?.id || undefined,
    )
    .filter(Boolean) as string[];

/**
 * Who caused the write. Only an API client with the `integration` role can
 * name itself further through `X-Mzinga-Origin`, so nobody else can pose as an
 * integration and get around loop protection.
 */
export const ResolveOrigin = (
  user: Caller | null | undefined,
  context: EventRequestContext = {},
  payloadAPI?: string,
): string => {
  if (!user) {
    if (context.origin) {
      return context.origin;
    }
    return payloadAPI === "local" ? "system" : "anonymous";
  }
  if (user.collection === API_CLIENTS) {
    const name = user.name || String(user.id);
    if (roleIds(user.roles).includes(INTEGRATION_ROLE)) {
      return context.requestedOrigin
        ? `integration:${name}:${context.requestedOrigin}`
        : `integration:${name}`;
    }
    return `apiclient:${name}`;
  }
  if (user._strategy === "api-key") {
    return `apikey:${user.id}`;
  }
  return `user:${user.id}`;
};

/**
 * How a pipeline names itself in `X-Mzinga-Origin`, so that it isn't started
 * by its own changes (K48).
 */
export const PipelineOrigin = (pipelineId: string): string =>
  `pipeline/${pipelineId}`;

/** False for callers without the `integration` role: ResolveOrigin drops their header. */
export const IsFromPipeline = (origin: string, pipelineId: string): boolean =>
  origin.startsWith("integration:") &&
  origin.endsWith(`:${PipelineOrigin(pipelineId)}`);

const localeOf = (locale: unknown): string | undefined =>
  locale === "*"
    ? ALL_LOCALES
    : typeof locale === "string" && locale
      ? locale
      : undefined;

const activeTraceId = (): string | undefined => {
  const traceId = trace.getActiveSpan()?.spanContext().traceId;
  return traceId && !/^0+$/.test(traceId) ? traceId : undefined;
};

/** Event context of a hook call, from its `req` and `context` arguments. */
export const ResolveEventContext = (args: {
  req?: {
    user?: Caller | null;
    payloadAPI?: string;
    context?: unknown;
    locale?: unknown;
  };
  context?: unknown;
}): ResolvedEventContext => {
  const contexts = [args.context, args.req?.context];
  const eventContext = (contexts
    .map((c) => (c as Record<string, unknown>)?.[EVENT_CONTEXT_KEY])
    .find(Boolean) || {}) as EventRequestContext;
  const locale = localeOf(args.req?.locale);
  return {
    ...(locale ? { locale } : {}),
    origin: ResolveOrigin(args.req?.user, eventContext, args.req?.payloadAPI),
    hops: eventContext.hops || 0,
    correlationId: eventContext.correlationId || activeTraceId(),
  };
};
