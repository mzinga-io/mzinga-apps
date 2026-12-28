import type { Response } from "express";
import type { Endpoint } from "mzinga/config";
import type { PayloadRequest } from "mzinga/types";
import { AUDIT_LOG_SLUG } from "../audit/AuditLog";
import { AccessUtils } from "../utils/AccessUtils";
import {
  Fail,
  IntParam,
  MANAGEMENT_PREFIX,
  RequireAdminOr,
  SendError,
  StringParam,
} from "./ManagementApi";

/** Read-only audit log (decision AO1): admins and `auditRead` roles. */
const AUDIT = `${MANAGEMENT_PREFIX}/audit-log`;

const allowed = (req: PayloadRequest, res: Response) =>
  RequireAdminOr(
    req,
    res,
    AccessUtils.GetAuditReadRoles(),
    "the auditRead capability",
  );

const View = (doc: Record<string, any>) => ({
  id: doc.id,
  time: doc.createdAt,
  action: doc.action,
  collection: doc.collectionSlug ?? null,
  documentId: doc.documentId ?? null,
  outcome: doc.outcome,
  administration: Boolean(doc.administration),
  actor: doc.actor || { type: "system" },
  origin: doc.origin ?? null,
  correlationId: doc.correlationId ?? null,
  summary: doc.summary ?? null,
  changes: doc.changes ?? [],
  details: doc.details ?? null,
  expiresAt: doc.expiresAt ?? null,
});

const MAX_VALUES = 100;
const ListParam = (value: unknown): string[] =>
  (Array.isArray(value) ? value : [value])
    .flatMap((v) => (typeof v === "string" ? v.split(",") : []))
    .map((v) => v.trim())
    .filter(Boolean)
    .slice(0, MAX_VALUES);

const ISO = (value: string | undefined) =>
  value && !Number.isNaN(Date.parse(value))
    ? new Date(value).toISOString()
    : null;

export const listAuditLog = async (req: PayloadRequest, res: Response) => {
  if (!allowed(req, res)) return;
  try {
    const limit = IntParam(req.query?.limit, 50, 1, 200);
    const page = IntParam(req.query?.page, 1, 1, 100_000);
    const where: Record<string, unknown> = {};
    for (const [param, field] of [
      ["documentId", "documentId"],
      ["actor", "actor.id"],
      ["correlationId", "correlationId"],
    ]) {
      const value = StringParam(req.query?.[param]);
      if (value) where[field] = { equals: value };
    }
    // Several values, separated by commas or as a repeated parameter.
    for (const [param, field] of [
      ["action", "action"],
      ["collection", "collectionSlug"],
    ]) {
      const values = ListParam(req.query?.[param]);
      if (values.length) where[field] = { in: values };
    }
    const administration = StringParam(req.query?.administration);
    if (administration) {
      if (administration !== "true" && administration !== "false") {
        Fail(
          res,
          400,
          "invalid",
          "administration must be true or false",
          "administration",
        );
        return;
      }
      where.administration = { equals: administration === "true" };
    }
    const outcome = StringParam(req.query?.outcome);
    if (outcome) {
      if (outcome !== "success" && outcome !== "failure") {
        Fail(
          res,
          400,
          "invalid",
          "outcome must be success or failure",
          "outcome",
        );
        return;
      }
      where.outcome = { equals: outcome };
    }
    const since = StringParam(req.query?.since);
    const until = StringParam(req.query?.until);
    for (const [name, value] of [
      ["since", since],
      ["until", until],
    ]) {
      if (value && !ISO(value)) {
        Fail(res, 400, "invalid", `${name} must be an ISO 8601 date`, name);
        return;
      }
    }
    if (since || until) {
      where.createdAt = {
        ...(since ? { greater_than_equal: ISO(since) } : {}),
        ...(until ? { less_than: ISO(until) } : {}),
      };
    }
    const result = await req.payload.find({
      collection: AUDIT_LOG_SLUG,
      where,
      limit,
      page,
      sort: "-createdAt",
      depth: 0,
      user: req.user,
      overrideAccess: false,
    } as any);
    res.status(200).json({
      docs: (result?.docs || []).map((d) => View(d as Record<string, any>)),
      totalDocs: result?.totalDocs ?? 0,
      page,
      limit,
      hasNextPage: Boolean(result?.hasNextPage),
    });
  } catch (error) {
    SendError(req, res, error);
  }
};

export const getAuditEntry = async (req: PayloadRequest, res: Response) => {
  if (!allowed(req, res)) return;
  try {
    const doc = await req.payload.findByID({
      collection: AUDIT_LOG_SLUG,
      id: String(req.params.id),
      depth: 0,
      user: req.user,
      overrideAccess: false,
      disableErrors: true,
    } as any);
    if (!doc) {
      Fail(res, 404, "not_found", "Audit entry not found");
      return;
    }
    res.status(200).json(View(doc as Record<string, any>));
  } catch (error) {
    SendError(req, res, error);
  }
};

export const auditLogEndpoints: Endpoint[] = [
  { path: AUDIT, method: "get", handler: listAuditLog },
  { path: `${AUDIT}/:id`, method: "get", handler: getAuditEntry },
];
