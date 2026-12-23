import type { Response } from "express";
import type { Endpoint } from "mzinga/config";
import type { PayloadRequest } from "mzinga/types";
import { EVENT_MODE_KEY, ResolveOrigin } from "../events/EventContext";
import type { EventMode } from "../events/EventContext";
import { MZingaLogger } from "../utils/MZingaLogger";
import {
  DEFAULT_TTL_HOURS,
  IDEMPOTENCY_COLLECTION,
  IdempotencyStore,
  IsValidIdempotencyKey,
  RequestHash,
} from "./IdempotencyStore";
import type { IdempotencyCollection, StoredResponse } from "./IdempotencyStore";
import type { IngestionSettings } from "./IngestionSettings";

export const MAX_DOCS_PER_CALL = 500;
export const DEFAULT_CONCURRENCY = 8;
const MAX_CONCURRENCY = 32;
const INDEX_RETRY_MS = 60_000;

export type ItemStatus =
  "created" | "updated" | "deleted" | "notFound" | "failed";

export type ItemResult = {
  index: number;
  externalId?: string | number;
  status: ItemStatus;
  id?: string | number;
  error?: string;
};

export type UpsertResponse = {
  created: number;
  updated: number;
  deleted: number;
  notFound: number;
  failed: number;
  results: ItemResult[];
};

type Item = Record<string, unknown> & { op?: unknown };

const errorBody = (message: string) => ({ errors: [{ message }] });

const isExternalId = (value: unknown): value is string | number =>
  (typeof value === "string" && value.trim() !== "") ||
  (typeof value === "number" && Number.isFinite(value));

const errorMessage = (error: unknown): string => {
  const e = error as { message?: string; data?: unknown };
  const details = Array.isArray((e?.data as { errors?: unknown[] })?.errors)
    ? ` ${JSON.stringify((e.data as { errors: unknown[] }).errors)}`
    : "";
  return `${e?.message || String(error)}${details}`;
};

/** Runs tasks with at most `limit` in flight. */
const runLimited = async <T>(
  count: number,
  limit: number,
  task: (index: number) => Promise<T>,
): Promise<T[]> => {
  const results: T[] = new Array(count);
  let next = 0;
  const worker = async () => {
    while (next < count) {
      const index = next++;
      results[index] = await task(index);
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(limit, count) }, () => worker()),
  );
  return results;
};

const concurrency = (env: Record<string, unknown>): number => {
  const value = Number(env.INGESTION_CONCURRENCY);
  return Number.isInteger(value) && value > 0
    ? Math.min(value, MAX_CONCURRENCY)
    : DEFAULT_CONCURRENCY;
};

type IndexState = { ready?: Promise<void>; failedAt?: number; error?: string };

/**
 * POST /api/<slug>/upsert: idempotent bulk create, update and delete by
 * external identifier. Phase 3 of the implementation plan.
 *
 * Body: { docs: [{ <externalIdField>: "...", op?: "upsert" | "delete", ...fields }],
 *         events?: "perRecord" | "none" }
 *
 * Every item goes through the Local API with the caller's user and
 * `overrideAccess: false`, so access control, validation, hooks and versions
 * apply, and each write has its own transaction.
 */
export class UpsertEndpoint {
  private index: IndexState = {};
  private static store: IdempotencyStore | null = null;

  constructor(
    private readonly settings: IngestionSettings,
    private readonly env: Record<string, unknown> = process.env,
  ) {}

  ToEndpoint(): Endpoint {
    return {
      path: "/upsert",
      method: "post",
      custom: { openapi: this.Describe() },
      handler: (req, res) =>
        this.Handle(req as PayloadRequest, res).catch((error) => {
          MZingaLogger.Instance?.error(
            `[INGESTION] ${this.settings.slug}: ${errorMessage(error)}`,
          );
          if (!res.headersSent) {
            res
              .status(500)
              .json(errorBody("The upsert couldn't be completed."));
          }
        }),
    };
  }

  /** OpenAPI operation, for `GET /api/openapi.json`. */
  private Describe(): object {
    const { externalIdField, slug } = this.settings;
    const count = { type: "integer" };
    const id = { oneOf: [{ type: "string" }, { type: "number" }] };
    const error = (description: string) => ({
      description,
      content: {
        "application/json": { schema: { $ref: "#/components/schemas/Error" } },
      },
    });
    return {
      operationId: `${slug}_upsert`,
      summary: "Create, update or delete documents by external ID",
      description:
        "Safe to repeat. Every item is handled on its own: check `results` for the ones that failed.",
      parameters: [
        {
          name: "Idempotency-Key",
          in: "header",
          description:
            "A repeated call with the same key and body gets the first response again.",
          schema: { type: "string", pattern: "^[A-Za-z0-9._:-]{1,128}$" },
        },
      ],
      requestBody: {
        required: true,
        content: {
          "application/json": {
            schema: {
              type: "object",
              required: ["docs"],
              properties: {
                docs: {
                  type: "array",
                  minItems: 1,
                  maxItems: MAX_DOCS_PER_CALL,
                  items: {
                    type: "object",
                    additionalProperties: true,
                    required: [externalIdField],
                    properties: {
                      [externalIdField]: id,
                      op: {
                        type: "string",
                        enum: ["upsert", "delete"],
                        default: "upsert",
                      },
                    },
                  },
                },
                events: {
                  type: "string",
                  enum: ["perRecord", "none"],
                  default: "perRecord",
                },
              },
            },
          },
        },
      },
      responses: {
        "200": {
          description: "What happened to each item",
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["results"],
                properties: {
                  created: count,
                  updated: count,
                  deleted: count,
                  notFound: count,
                  failed: count,
                  results: {
                    type: "array",
                    items: {
                      type: "object",
                      required: ["index", "status"],
                      properties: {
                        index: count,
                        externalId: id,
                        status: {
                          type: "string",
                          enum: [
                            "created",
                            "updated",
                            "deleted",
                            "notFound",
                            "failed",
                          ],
                        },
                        id,
                        error: { type: "string" },
                      },
                    },
                  },
                },
              },
            },
          },
        },
        "400": error("Invalid request"),
        "401": error("Not authenticated"),
        "409": error(
          "The same key is still being processed, or external IDs aren't unique",
        ),
        "422": error("The key was used with a different body"),
      },
    };
  }

  private Store(req: PayloadRequest): IdempotencyStore {
    if (!UpsertEndpoint.store) {
      const ttl = Number(this.env.INGESTION_IDEMPOTENCY_TTL_HOURS);
      UpsertEndpoint.store = new IdempotencyStore(
        () =>
          (
            req.payload.db as unknown as {
              connection: {
                db: { collection: (name: string) => IdempotencyCollection };
              };
            }
          ).connection.db.collection(IDEMPOTENCY_COLLECTION),
        Number.isFinite(ttl) && ttl > 0 ? ttl : DEFAULT_TTL_HOURS,
      );
    }
    return UpsertEndpoint.store;
  }

  /** Unique index on the external id; values that aren't strings or numbers are left out. */
  private EnsureIndex(req: PayloadRequest): Promise<void> {
    const state = this.index;
    if (
      state.failedAt &&
      Date.now() - state.failedAt < INDEX_RETRY_MS &&
      state.error
    ) {
      return Promise.reject(new Error(state.error));
    }
    if (!state.ready) {
      const { externalIdField } = this.settings;
      const model = (
        req.payload.db as unknown as {
          collections: Record<
            string,
            {
              collection: { createIndex: IdempotencyCollection["createIndex"] };
            }
          >;
        }
      ).collections[this.settings.slug];
      state.ready = model.collection
        .createIndex(
          { [externalIdField]: 1 },
          {
            unique: true,
            name: `mzinga_external_id_${externalIdField}`,
            partialFilterExpression: {
              [externalIdField]: { $type: ["string", "number"] },
            },
          },
        )
        .then(() => undefined)
        .catch((error) => {
          this.index = {
            failedAt: Date.now(),
            error: `The unique index on "${externalIdField}" couldn't be created (${errorMessage(error)}). Remove duplicate values of "${externalIdField}" and retry.`,
          };
          throw new Error(this.index.error);
        });
    }
    return state.ready;
  }

  async Handle(req: PayloadRequest, res: Response): Promise<void> {
    res.set("Cache-Control", "no-store");
    if (!req.user) {
      res.status(401).json(errorBody("Unauthorized"));
      return;
    }
    const body = (req.body || {}) as { docs?: unknown; events?: unknown };
    const validation = this.Validate(body);
    if (typeof validation === "string") {
      res.status(400).json(errorBody(validation));
      return;
    }
    const { docs, events } = validation;

    const header = req.headers?.["idempotency-key"];
    const key = Array.isArray(header) ? header[0] : header;
    if (key !== undefined && !IsValidIdempotencyKey(key)) {
      res
        .status(400)
        .json(
          errorBody(
            "Idempotency-Key must be 1 to 128 letters, digits, '.', '_', ':' or '-'.",
          ),
        );
      return;
    }

    try {
      await this.EnsureIndex(req);
    } catch (error) {
      res.status(409).json(errorBody(errorMessage(error)));
      return;
    }

    if (!key) {
      const result = await this.Run(req, docs, events);
      res.status(200).json(result);
      return;
    }

    const store = this.Store(req);
    const scope = `${this.settings.slug}:${ResolveOrigin(req.user)}`;
    const claim = await store.Claim(scope, key, RequestHash(body));
    if (claim.kind === "replay") {
      res.set("Idempotent-Replayed", "true");
      res.status(claim.response.status).json(claim.response.body);
      return;
    }
    if (claim.kind === "conflict") {
      if (claim.reason === "different-request") {
        res
          .status(422)
          .json(
            errorBody(
              "This Idempotency-Key was already used with a different request.",
            ),
          );
      } else {
        res
          .status(409)
          .json(
            errorBody("A request with this Idempotency-Key is still running."),
          );
      }
      return;
    }
    let result: UpsertResponse;
    try {
      result = await this.Run(req, docs, events);
    } catch (error) {
      await store.Release(scope, key).catch(() => undefined);
      throw error;
    }
    const response: StoredResponse = { status: 200, body: result };
    await store.Complete(scope, key, response);
    res.status(200).json(result);
  }

  private Validate(body: {
    docs?: unknown;
    events?: unknown;
  }): { docs: Item[]; events: EventMode } | string {
    if (!Array.isArray(body.docs) || body.docs.length === 0) {
      return '"docs" must be a non-empty array.';
    }
    if (body.docs.length > MAX_DOCS_PER_CALL) {
      return `At most ${MAX_DOCS_PER_CALL} docs per call.`;
    }
    if (
      body.docs.some((d) => !d || typeof d !== "object" || Array.isArray(d))
    ) {
      return 'Every item in "docs" must be an object.';
    }
    const events = (body.events ?? "perRecord") as string;
    if (events === "summary") {
      return 'events: "summary" needs guaranteed delivery (outbox, Phase 2) and isn\'t available yet. Use "perRecord" or, on read models, "none".';
    }
    if (events !== "perRecord" && events !== "none") {
      return 'events must be "perRecord" or "none".';
    }
    if (events === "none" && !this.settings.readModel) {
      return 'events: "none" is only allowed on read-model collections (custom.readModel), so subscribers of this collection keep getting every change.';
    }
    return { docs: body.docs as Item[], events };
  }

  private async Run(
    req: PayloadRequest,
    docs: Item[],
    events: EventMode,
  ): Promise<UpsertResponse> {
    const { externalIdField } = this.settings;
    const seen = new Set<string>();
    const duplicates = new Set<number>();
    docs.forEach((doc, index) => {
      const id = doc[externalIdField];
      if (isExternalId(id)) {
        const k = `${typeof id}:${id}`;
        if (seen.has(k)) {
          duplicates.add(index);
        }
        seen.add(k);
      }
    });
    const results = await runLimited(
      docs.length,
      concurrency(this.env),
      (index) =>
        duplicates.has(index)
          ? Promise.resolve<ItemResult>({
              index,
              externalId: docs[index][externalIdField] as string | number,
              status: "failed",
              error: `Duplicate "${externalIdField}" in this request.`,
            })
          : this.RunItem(req, docs[index], index, events),
    );
    const count = (status: ItemStatus) =>
      results.filter((r) => r.status === status).length;
    return {
      created: count("created"),
      updated: count("updated"),
      deleted: count("deleted"),
      notFound: count("notFound"),
      failed: count("failed"),
      results,
    };
  }

  private async RunItem(
    req: PayloadRequest,
    item: Item,
    index: number,
    events: EventMode,
  ): Promise<ItemResult> {
    const { slug, externalIdField } = this.settings;
    const externalId = item[externalIdField];
    const op = item.op ?? "upsert";
    if (op !== "upsert" && op !== "delete") {
      return {
        index,
        status: "failed",
        error: 'op must be "upsert" or "delete".',
      };
    }
    if (!isExternalId(externalId)) {
      return {
        index,
        status: "failed",
        error: `"${externalIdField}" is required (string or number).`,
      };
    }
    // A fresh Local API request per call: its own transaction and context.
    const local = {
      collection: slug,
      user: req.user,
      overrideAccess: false,
      depth: 0,
      locale: req.locale,
      fallbackLocale: req.fallbackLocale,
      context: { ...(req.context || {}), [EVENT_MODE_KEY]: events },
    };
    try {
      const found = await req.payload.find({
        ...local,
        where: { [externalIdField]: { equals: externalId } },
        limit: 2,
        pagination: false,
      });
      if (found.docs.length > 1) {
        return {
          index,
          externalId,
          status: "failed",
          error: `More than one document has this "${externalIdField}".`,
        };
      }
      const existing = found.docs[0] as { id: string | number } | undefined;
      if (op === "delete") {
        if (!existing) {
          return { index, externalId, status: "notFound" };
        }
        await req.payload.delete({ ...local, id: existing.id });
        return { index, externalId, status: "deleted", id: existing.id };
      }
      const data = { ...item };
      delete data.op;
      delete data.id;
      if (existing) {
        await req.payload.update({ ...local, id: existing.id, data });
        return { index, externalId, status: "updated", id: existing.id };
      }
      const created = (await req.payload.create({ ...local, data })) as {
        id: string | number;
      };
      return { index, externalId, status: "created", id: created.id };
    } catch (error) {
      return {
        index,
        externalId,
        status: "failed",
        error: errorMessage(error),
      };
    }
  }
}
