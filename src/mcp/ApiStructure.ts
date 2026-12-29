import { createOpenAPIDocument, type OpenAPIDocument } from "@mzinga/openapi";
import { getAccessResults } from "mzinga/auth";
import type { PayloadRequest } from "mzinga/types";
import { API_CLIENTS_SLUG } from "../utils/ApiClientKeys";

const TITLE = "Mzinga content API";
/** Internal collections, which an anonymous caller has no use for. */
const NOT_PUBLIC = [API_CLIENTS_SLUG, "payload-preferences"];
const METHODS = ["get", "post", "put", "patch", "delete"];
const SCHEMA_REF = /^#\/components\/([^/]+)\/([^/]+)$/;

export type EntitySummary = {
  name: string;
  description?: string;
  operations: { method: string; path: string; summary?: string }[];
};

/**
 * The request the permissions are computed for. Its body is the MCP message,
 * which access functions would take for the data of a document.
 */
export const RequestOf = (
  req: PayloadRequest,
  caller: "anonymous" | "same",
): PayloadRequest =>
  Object.create(req, {
    body: { value: undefined, writable: true },
    query: { value: {}, writable: true },
    context: { value: {}, writable: true },
    ...(caller === "anonymous"
      ? {
          user: { value: null, writable: true },
          headers: { value: {}, writable: true },
          rawHeaders: { value: [], writable: true },
          cookies: { value: {}, writable: true },
        }
      : {}),
  });

type EntityAccess = Record<string, { permission?: boolean } | undefined>;

/** What a caller needs for an endpoint that a collection adds, by its method. */
const NEEDED: Record<string, string[]> = {
  get: ["read"],
  delete: ["delete"],
};

/**
 * The endpoints that collections add themselves (by slug, upsert) say nothing
 * about permissions: only the ones the caller may use stay in the description.
 */
const withAllowedEndpoints = <
  T extends { slug: string; endpoints?: false | { method: string }[] },
>(
  entity: T,
  access: EntityAccess | undefined,
): T => ({
  ...entity,
  endpoints: (entity.endpoints || []).filter(({ method }) =>
    (NEEDED[method.toLowerCase()] || ["create", "update"]).every(
      (operation) => access?.[operation]?.permission,
    ),
  ),
});

/**
 * The description of the API with what the caller may use, made from the
 * configuration only, as GET /api/openapi.json.
 */
export const DescribeApi = async (
  req: PayloadRequest,
  caller: "anonymous" | "same",
): Promise<OpenAPIDocument> => {
  const permissions = await getAccessResults({ req: RequestOf(req, caller) });
  const { config, db } = req.payload;
  const anonymous = caller === "anonymous";
  return createOpenAPIDocument(
    {
      ...config,
      // Endpoints outside collections have no permissions to look at.
      endpoints: anonymous ? [] : config.endpoints,
      collections: config.collections.map((collection) =>
        withAllowedEndpoints(
          collection,
          permissions.collections?.[collection.slug] as unknown as EntityAccess,
        ),
      ),
      globals: config.globals.map((global) =>
        withAllowedEndpoints(
          global,
          permissions.globals?.[global.slug] as unknown as EntityAccess,
        ),
      ),
    },
    {
      info: { title: TITLE },
      defaultIDType: db.defaultIDType,
      permissions,
      ...(anonymous ? { exclude: NOT_PUBLIC } : {}),
    },
  );
};

const operationsOf = (document: OpenAPIDocument) =>
  Object.entries(document.paths).flatMap(([path, item]) =>
    METHODS.filter((method) => (item as any)[method]).map((method) => ({
      path,
      method,
      operation: (item as any)[method] as {
        summary?: string;
        tags?: string[];
      },
    })),
  );

/** Collections and globals, with the operations of each. */
export const ListEntities = (document: OpenAPIDocument): EntitySummary[] => {
  const entities = new Map<string, EntitySummary>();
  const descriptions = new Map(
    ((document.tags || []) as { name: string; description?: string }[]).map(
      (tag) => [tag.name, tag.description],
    ),
  );
  for (const { path, method, operation } of operationsOf(document)) {
    for (const name of operation.tags || []) {
      const description = descriptions.get(name);
      const entity = entities.get(name) || {
        name,
        ...(description ? { description } : {}),
        operations: [],
      };
      entity.operations.push({
        method: method.toUpperCase(),
        path,
        ...(operation.summary ? { summary: operation.summary } : {}),
      });
      entities.set(name, entity);
    }
  }
  return Array.from(entities.values()).sort((a, b) =>
    a.name.localeCompare(b.name),
  );
};

const refsIn = (value: unknown, found: Set<string>): Set<string> => {
  if (Array.isArray(value)) {
    value.forEach((item) => refsIn(item, found));
  } else if (value && typeof value === "object") {
    for (const [key, item] of Object.entries(value)) {
      if (key === "$ref" && typeof item === "string") {
        found.add(item);
      } else {
        refsIn(item, found);
      }
    }
  }
  return found;
};

/**
 * One collection or global: its operations and every schema they use, as a
 * complete OpenAPI document. Null when the caller can't use it, or it doesn't
 * exist: the answer is the same.
 */
export const DescribeEntity = (
  document: OpenAPIDocument,
  name: string,
): OpenAPIDocument | null => {
  const paths: Record<string, Record<string, unknown>> = {};
  for (const { path, method, operation } of operationsOf(document)) {
    if (operation.tags?.includes(name)) {
      paths[path] = { ...paths[path], [method]: operation };
    }
  }
  if (!Object.keys(paths).length) {
    return null;
  }
  const all = document.components as unknown as Record<
    string,
    Record<string, unknown>
  >;
  const components: Record<string, Record<string, unknown>> = {
    securitySchemes: all.securitySchemes,
  };
  const pending = Array.from(refsIn(paths, new Set()));
  const seen = new Set(pending);
  while (pending.length) {
    const [, kind, key] = pending.pop().match(SCHEMA_REF) || [];
    const component = kind && all[kind]?.[key];
    if (!component) {
      continue;
    }
    components[kind] = { ...components[kind], [key]: component };
    refsIn(component, new Set()).forEach((ref) => {
      if (!seen.has(ref)) {
        seen.add(ref);
        pending.push(ref);
      }
    });
  }
  return {
    ...document,
    paths,
    components,
    tags: ((document.tags || []) as { name: string }[]).filter(
      (tag) => tag.name === name,
    ),
  } as unknown as OpenAPIDocument;
};
