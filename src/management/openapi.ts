import type { Response } from "express";
import type { Endpoint } from "mzinga/config";
import type { PayloadRequest } from "mzinga/types";
import { MANAGEMENT_PREFIX } from "./ManagementApi";

const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const json = (schema: object) => ({ "application/json": { schema } });
const errors = {
  "400": { description: "Invalid request", content: json(ref("Errors")) },
  "401": { description: "Not authenticated", content: json(ref("Errors")) },
  "403": { description: "Not an admin", content: json(ref("Errors")) },
};
const notFound = {
  "404": { description: "Not found", content: json(ref("Errors")) },
};
const idParam = {
  name: "id",
  in: "path",
  required: true,
  schema: { type: "string" },
};
const ifMatch = {
  name: "If-Match",
  in: "header",
  required: false,
  description: "ETag from a previous response; 412 when the resource changed.",
  schema: { type: "string" },
};

const conflict = {
  "409": {
    description: "Another definition uses the slug",
    content: json(ref("Errors")),
  },
};
const entitySlugParam = {
  name: "slug",
  in: "path",
  required: true,
  schema: { type: "string" },
};
const restartParam = {
  name: "restart",
  in: "query",
  description: "Start a rolling restart when the change needs one.",
  schema: { type: "boolean", default: false },
};

const eventIdParam = {
  name: "eventId",
  in: "path",
  required: true,
  schema: { type: "string" },
};
const deliveryFilters = [
  {
    name: "status",
    in: "query",
    schema: {
      type: "string",
      enum: ["pending", "delivered", "dead", "cancelled"],
    },
  },
  {
    name: "since",
    in: "query",
    schema: { type: "string", format: "date-time" },
  },
  {
    name: "until",
    in: "query",
    schema: { type: "string", format: "date-time" },
  },
  {
    name: "limit",
    in: "query",
    schema: { type: "integer", default: 50, maximum: 200 },
  },
  {
    name: "cursor",
    in: "query",
    description: "`nextCursor` of the previous page.",
    schema: { type: "string" },
  },
];

/** Paths, added to by later slices (deliveries, signing). */
export const OpenApiPaths: Record<string, Record<string, object>> = {
  "/event-subscriptions": {
    get: {
      summary: "List event subscriptions",
      parameters: [
        { name: "collection", in: "query", schema: { type: "string" } },
        { name: "event", in: "query", schema: { type: "string" } },
        { name: "enabled", in: "query", schema: { type: "boolean" } },
        {
          name: "source",
          in: "query",
          description:
            "`env` or `all` also list the HOOKSURL_* subscriptions (read-only).",
          schema: {
            type: "string",
            enum: ["api", "env", "all"],
            default: "api",
          },
        },
        {
          name: "limit",
          in: "query",
          schema: { type: "integer", default: 50, maximum: 200 },
        },
        { name: "page", in: "query", schema: { type: "integer", default: 1 } },
      ],
      responses: {
        "200": {
          description: "A page of subscriptions",
          content: json({
            type: "object",
            properties: {
              docs: { type: "array", items: ref("EventSubscription") },
              env: { type: "array", items: { type: "object" } },
              totalDocs: { type: "integer" },
              page: { type: "integer" },
              limit: { type: "integer" },
              hasNextPage: { type: "boolean" },
            },
          }),
        },
        ...errors,
      },
    },
    post: {
      summary: "Create an event subscription",
      requestBody: {
        required: true,
        content: json(ref("EventSubscriptionInput")),
      },
      responses: {
        "201": {
          description: "Created",
          content: json(ref("EventSubscription")),
        },
        ...errors,
      },
    },
  },
  "/event-subscriptions/by-key/{key}": {
    put: {
      summary: "Create or replace an event subscription by key (idempotent)",
      parameters: [
        { name: "key", in: "path", required: true, schema: { type: "string" } },
        ifMatch,
      ],
      requestBody: {
        required: true,
        content: json(ref("EventSubscriptionInput")),
      },
      responses: {
        "200": {
          description: "Replaced",
          content: json(ref("EventSubscription")),
        },
        "201": {
          description: "Created",
          content: json(ref("EventSubscription")),
        },
        "412": { description: "If-Match failed", content: json(ref("Errors")) },
        ...errors,
      },
    },
  },
  "/event-subscriptions/{id}": {
    get: {
      summary: "Read an event subscription",
      parameters: [idParam],
      responses: {
        "200": {
          description: "The subscription",
          content: json(ref("EventSubscription")),
        },
        ...errors,
        ...notFound,
      },
    },
    patch: {
      summary: "Update part of an event subscription",
      parameters: [idParam, ifMatch],
      requestBody: {
        required: true,
        content: json(ref("EventSubscriptionInput")),
      },
      responses: {
        "200": {
          description: "Updated",
          content: json(ref("EventSubscription")),
        },
        "412": { description: "If-Match failed", content: json(ref("Errors")) },
        ...errors,
        ...notFound,
      },
    },
    delete: {
      summary:
        "Delete an event subscription (pending deliveries are cancelled)",
      parameters: [idParam, ifMatch],
      responses: { "204": { description: "Deleted" }, ...errors, ...notFound },
    },
  },
  "/event-subscriptions/{id}/rotate-secret": {
    post: {
      summary:
        "New signing secret, returned once; the previous one signs for graceSeconds",
      parameters: [idParam, ifMatch],
      requestBody: {
        required: false,
        content: json({
          type: "object",
          properties: {
            graceSeconds: {
              type: "integer",
              minimum: 0,
              maximum: 604800,
              default: 86400,
            },
          },
        }),
      },
      responses: {
        "200": {
          description: "The subscription with `secret`",
          content: json(ref("EventSubscription")),
        },
        "409": {
          description: "Signing is not enabled",
          content: json(ref("Errors")),
        },
        ...errors,
        ...notFound,
      },
    },
  },
  "/event-subscriptions/{id}/test": {
    post: {
      summary:
        "Send a mzinga.test event to this subscription only (through the outbox)",
      parameters: [idParam],
      responses: {
        "202": { description: "Queued; follow eventId in the delivery log" },
        "409": {
          description: "v1 RabbitMQ subscription",
          content: json(ref("Errors")),
        },
        ...errors,
        ...notFound,
      },
    },
  },
  "/event-subscriptions/{id}/deliveries": {
    get: {
      summary: "Delivery log of a subscription, newest first",
      parameters: [idParam, ...deliveryFilters],
      responses: {
        "200": {
          description: "A page of deliveries",
          content: json(ref("DeliveryPage")),
        },
        ...errors,
        ...notFound,
      },
    },
  },
  "/event-subscriptions/{id}/deliveries/replay": {
    post: {
      summary: "Replay the dead deliveries of a subscription",
      parameters: [idParam],
      requestBody: {
        required: false,
        content: json({
          type: "object",
          properties: {
            since: { type: "string", format: "date-time" },
            until: { type: "string", format: "date-time" },
          },
        }),
      },
      responses: {
        "200": { description: "How many were replayed" },
        ...errors,
        ...notFound,
      },
    },
  },
  "/deliveries": {
    get: {
      summary: "Deliveries across subscriptions, newest first",
      parameters: [
        { name: "collection", in: "query", schema: { type: "string" } },
        ...deliveryFilters,
      ],
      responses: {
        "200": {
          description: "A page of events",
          content: json(ref("DeliveryPage")),
        },
        ...errors,
      },
    },
  },
  "/entities/deleted": {
    get: {
      summary:
        "Deleted custom entity definitions that can be restored (kept in the audit log)",
      responses: {
        "200": {
          description: "Newest deletion of each slug that no definition uses",
          content: json({
            type: "object",
            properties: {
              docs: { type: "array", items: ref("DeletedEntity") },
            },
          }),
        },
        ...errors,
      },
    },
  },
  "/entities/{slug}/restore": {
    post: {
      summary: "Create a deleted definition again, as it was",
      parameters: [entitySlugParam, restartParam],
      responses: {
        "201": { description: "Restored" },
        ...errors,
        ...notFound,
        ...conflict,
      },
    },
  },
  "/instances": {
    get: {
      summary:
        "Running instances, and the custom entity definitions that wait for a restart (auth, upload, extends)",
      responses: {
        "200": {
          description:
            "instances (id, version, startedAt, heartbeatAt), pendingRestart (slug, change: added, changed or removed, and for an extension the collection it extends), restartSupported",
        },
        ...errors,
      },
    },
  },
  "/instances/restart": {
    post: {
      summary:
        "Rolling restart of the tenant's Mzinga Deployments (needs the chart's restart permission)",
      responses: {
        "202": {
          description: "Restart started: operationId, restartedAt, deployments",
        },
        "501": {
          description:
            "Not running in Kubernetes, or restart not enabled in the chart",
        },
        "502": { description: "One or more Deployments couldn't be patched" },
        ...errors,
      },
    },
  },
  "/roles": {
    get: {
      summary:
        "Roles with their capabilities (read-only; built-in roles included)",
      responses: { "200": { description: "All roles" }, ...errors },
    },
  },
  "/roles/{id}": {
    get: {
      summary: "One role",
      parameters: [
        { name: "id", in: "path", required: true, schema: { type: "string" } },
      ],
      responses: { "200": { description: "The role" }, ...errors },
    },
  },
  "/audit-log": {
    get: {
      summary: "Audit log entries, newest first (admins and auditRead roles)",
      parameters: [
        {
          name: "action",
          in: "query",
          description:
            "For example create, update, delete, rotate-secret, replay-delivery, restart-instance.",
          schema: { type: "string" },
        },
        { name: "collection", in: "query", schema: { type: "string" } },
        { name: "documentId", in: "query", schema: { type: "string" } },
        {
          name: "actor",
          in: "query",
          description: "Actor id (user or API client).",
          schema: { type: "string" },
        },
        { name: "correlationId", in: "query", schema: { type: "string" } },
        {
          name: "outcome",
          in: "query",
          schema: { type: "string", enum: ["success", "failure"] },
        },
        {
          name: "since",
          in: "query",
          schema: { type: "string", format: "date-time" },
        },
        {
          name: "until",
          in: "query",
          schema: { type: "string", format: "date-time" },
        },
        {
          name: "limit",
          in: "query",
          schema: { type: "integer", default: 50, maximum: 200 },
        },
        { name: "page", in: "query", schema: { type: "integer", default: 1 } },
      ],
      responses: { "200": { description: "A page of entries" }, ...errors },
    },
  },
  "/audit-log/{id}": {
    get: {
      summary: "One audit log entry",
      parameters: [
        { name: "id", in: "path", required: true, schema: { type: "string" } },
      ],
      responses: { "200": { description: "The entry" }, ...errors },
    },
  },
  "/deliveries/stats": {
    get: {
      summary: "Pending and dead counts, age of the oldest pending event",
      responses: { "200": { description: "Stats" }, ...errors },
    },
  },
  "/deliveries/{eventId}": {
    get: {
      summary: "One event with all its destinations",
      parameters: [
        eventIdParam,
        {
          name: "include",
          in: "query",
          description: "`body` adds the stored payload (logged).",
          schema: { type: "string", enum: ["body"] },
        },
      ],
      responses: {
        "200": { description: "The event" },
        ...errors,
        ...notFound,
      },
    },
  },
  "/deliveries/{eventId}/replay": {
    post: {
      summary: "Send an event again (dead destinations, or all with ?all=true)",
      parameters: [
        eventIdParam,
        { name: "all", in: "query", schema: { type: "boolean" } },
      ],
      responses: {
        "200": { description: "How many destinations" },
        ...errors,
        ...notFound,
      },
    },
  },
  "/event-types": {
    get: {
      summary: "Collections, hooks and fields that can be subscribed to",
      responses: { "200": { description: "The catalogue" }, ...errors },
    },
  },
};

const target = {
  oneOf: [
    {
      type: "object",
      required: ["type", "url"],
      properties: {
        type: { type: "string", enum: ["http"] },
        url: { type: "string", format: "uri" },
      },
    },
    {
      type: "object",
      required: ["type"],
      properties: { type: { type: "string", enum: ["rabbitmq"] } },
    },
  ],
};

const inputProperties = {
  key: { type: "string", pattern: "^[a-z0-9]([a-z0-9-]{0,62}[a-z0-9])?$" },
  description: { type: "string", nullable: true },
  enabled: { type: "boolean", default: true },
  collection: { type: "string" },
  field: { type: "string", nullable: true },
  events: { type: "array", items: { type: "string" }, minItems: 1 },
  target,
  envelopeVersion: { type: "integer", enum: [1, 2], default: 2 },
  signing: {
    type: "object",
    properties: { enabled: { type: "boolean", default: false } },
  },
};

export const OpenApiDocument = () => ({
  openapi: "3.0.3",
  info: {
    title: "Mzinga management API",
    version: "1",
    description:
      "Admin-only API for configuring Mzinga (implementation plan Phase 5). Authenticate as an admin user or with an API client holding the admin role (`Authorization: api-clients API-Key <key>`).",
  },
  servers: [{ url: `/api${MANAGEMENT_PREFIX}` }],
  paths: OpenApiPaths,
  components: {
    schemas: {
      Errors: {
        type: "object",
        properties: {
          errors: {
            type: "array",
            items: {
              type: "object",
              properties: {
                code: { type: "string" },
                message: { type: "string" },
                path: { type: "string" },
              },
            },
          },
        },
      },
      DeletedEntity: {
        type: "object",
        properties: {
          slug: { type: "string" },
          name: { type: "string" },
          extends: { type: "string", nullable: true },
          status: { type: "string", enum: ["draft", "published"] },
          deletedAt: { type: "string", format: "date-time" },
          deletedBy: { type: "string", nullable: true },
          definition: { type: "object" },
        },
      },
      DeliveryPage: {
        type: "object",
        properties: {
          docs: { type: "array", items: { type: "object" } },
          limit: { type: "integer" },
          nextCursor: { type: "string", nullable: true },
        },
      },
      EventSubscriptionInput: {
        type: "object",
        additionalProperties: false,
        properties: inputProperties,
      },
      EventSubscription: {
        type: "object",
        properties: {
          id: { type: "string" },
          source: { type: "string", enum: ["api"] },
          ...inputProperties,
          signing: {
            type: "object",
            properties: {
              enabled: { type: "boolean" },
              secretVersion: { type: "integer", nullable: true },
              rotatedAt: {
                type: "string",
                format: "date-time",
                nullable: true,
              },
            },
          },
          secret: {
            type: "string",
            description:
              "Returned once, when a signing secret is created or rotated.",
          },
          managedBy: { type: "string", nullable: true },
          createdAt: { type: "string", format: "date-time" },
          updatedAt: { type: "string", format: "date-time" },
        },
      },
    },
  },
});

/** The spec holds no tenant data, so it is readable without authentication. */
export const getOpenApi = (_req: PayloadRequest, res: Response) => {
  res.status(200).json(OpenApiDocument());
};

export const openApiEndpoints: Endpoint[] = [
  {
    path: `${MANAGEMENT_PREFIX}/openapi.json`,
    method: "get",
    handler: getOpenApi,
  },
] as unknown as Endpoint[];
