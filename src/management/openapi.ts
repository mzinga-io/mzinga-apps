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
  envelopeVersion: { type: "integer", enum: [1, 2], default: 1 },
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
