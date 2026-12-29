import type { ResolvedEventContext } from "./EventContext";
import { Ulid } from "./ulid";

export const ENVELOPE_SCHEMA_VERSION = "2";
export const CLOUDEVENTS_CONTENT_TYPE = "application/cloudevents+json";

/**
 * Envelope v2: a CloudEvents 1.0 event in structured mode. `data` is the v1
 * payload, unchanged, so moving a consumer to v2 means reading `data`.
 * Extension attributes are lowercase alphanumeric, as CloudEvents requires.
 */
export type EventEnvelope = {
  specversion: "1.0";
  id: string;
  source: string;
  type: string;
  subject?: string;
  time: string;
  datacontenttype: "application/json";
  tenant: string;
  origin: string;
  hops: number;
  correlationid: string;
  /**
   * Language that was saved, `all` when the save has every language. Absent when
   * it isn't known.
   */
  locale?: string;
  schemaversion: string;
  data: unknown;
};

type DocLike = { id?: string | number } | null | undefined;

/** `<collection>/<document id>`, when the hook knows the document. */
export const EventSubject = (
  collectionSlug: string,
  data: {
    doc?: unknown;
    originalDoc?: unknown;
    previousDoc?: unknown;
    data?: unknown;
  },
): string | undefined => {
  const id = [data.doc, data.originalDoc, data.previousDoc, data.data]
    .map((d) => (d as DocLike)?.id)
    .find((value) => value !== undefined && value !== null && value !== "");
  return id === undefined ? undefined : `${collectionSlug}/${id}`;
};

export const BuildEnvelope = (options: {
  type: string;
  data: unknown;
  subject?: string;
  context: ResolvedEventContext;
  tenant?: string;
  environment?: string;
  now?: Date;
}): EventEnvelope => {
  const now = options.now || new Date();
  const id = Ulid(now.getTime());
  const tenant = options.tenant || "unknown";
  const envelope: EventEnvelope = {
    specversion: "1.0",
    id,
    source: `mzinga/${tenant}/${options.environment || "local"}`,
    type: options.type,
    time: now.toISOString(),
    datacontenttype: "application/json",
    tenant,
    origin: options.context.origin,
    hops: options.context.hops,
    correlationid: options.context.correlationId || id,
    schemaversion: ENVELOPE_SCHEMA_VERSION,
    data: options.data,
  };
  if (options.subject) {
    envelope.subject = options.subject;
  }
  if (options.context.locale) {
    envelope.locale = options.context.locale;
  }
  return envelope;
};
