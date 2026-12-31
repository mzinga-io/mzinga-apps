import type { Response } from "express";
import type { PayloadRequest } from "mzinga/types";
import { SendQuestion } from "../privileged/PrivilegedModel";

/**
 * Shared pieces of the management API (`/api/management/v1`, implementation
 * plan Phase 5): admin check, one error shape, ETags.
 */
export const MANAGEMENT_PREFIX = "/management/v1";

export type ApiError = { code: string; message: string; path?: string };

export const Fail = (
  res: Response,
  status: number,
  code: string,
  message: string,
  path?: string,
) => {
  res
    .status(status)
    .json({ errors: [{ code, message, ...(path ? { path } : {}) }] });
};

/** Admins only: users or API clients (and later service accounts) with the `admin` role. */
export const RequireAdmin = (req: PayloadRequest, res: Response): boolean => {
  res.set("Cache-Control", "no-store");
  if (!req.user) {
    Fail(res, 401, "unauthorized", "Authentication required");
    return false;
  }
  if (!req.user.roles?.includes("admin")) {
    Fail(res, 403, "forbidden", "The admin role is required");
    return false;
  }
  return true;
};

const roleIdsOf = (user: PayloadRequest["user"]): string[] =>
  ((user?.roles as unknown[]) || [])
    .map((r) => (typeof r === "string" ? r : (r as { id?: string })?.id))
    .filter(Boolean) as string[];

/** Admins, or callers with one of `roles` (for example the `auditRead` roles). */
export const RequireAdminOr = (
  req: PayloadRequest,
  res: Response,
  roles: string[],
  description: string,
): boolean => {
  res.set("Cache-Control", "no-store");
  if (!req.user) {
    Fail(res, 401, "unauthorized", "Authentication required");
    return false;
  }
  const own = roleIdsOf(req.user);
  if (!own.includes("admin") && !own.some((r) => roles.includes(r))) {
    Fail(res, 403, "forbidden", `The admin role or ${description} is required`);
    return false;
  }
  return true;
};

/** Strong ETag from the document's id and last update. */
export const ETagOf = (doc: { id?: unknown; updatedAt?: string }) =>
  `"${String(doc.id)}-${doc.updatedAt ? Date.parse(doc.updatedAt) : 0}"`;

/** False (and a 412 sent) when `If-Match` is present and doesn't match. */
export const CheckIfMatch = (
  req: PayloadRequest,
  res: Response,
  doc: { id?: unknown; updatedAt?: string } | null,
): boolean => {
  const header = req.headers?.["if-match"];
  if (!header) {
    return true;
  }
  const expected = doc ? ETagOf(doc) : null;
  const values = String(header)
    .split(",")
    .map((v) => v.trim());
  if (values.includes("*") ? Boolean(doc) : values.includes(expected)) {
    return true;
  }
  Fail(
    res,
    412,
    "precondition_failed",
    "The resource changed since it was read (If-Match)",
  );
  return false;
};

type PayloadError = Error & {
  status?: number;
  data?: { field?: string; message?: string }[] | { errors?: unknown };
  problems?: { path: string; message: string }[];
};

/** Maps errors from the Local API to the management API error shape. */
export const SendError = (
  req: PayloadRequest,
  res: Response,
  error: unknown,
) => {
  if (SendQuestion(res, error)) {
    return;
  }
  const e = error as PayloadError;
  const status =
    e?.status && e.status >= 400 && e.status < 600 ? e.status : 500;
  if (Array.isArray(e?.problems)) {
    // A custom entity definition: every mistake with its place in it.
    res.status(status).json({
      errors: e.problems.map(({ path, message }) => ({
        code: "invalid",
        message,
        path: path ? `definition.${path}` : "definition",
      })),
    });
    return;
  }
  if (status === 400 && Array.isArray(e.data)) {
    res.status(400).json({
      errors: e.data.map((d) => ({
        code: "invalid",
        message: d.message || "Invalid value",
        ...(d.field ? { path: d.field } : {}),
      })),
    });
    return;
  }
  if (status >= 500) {
    req.payload?.logger?.error(`[MANAGEMENT] ${e?.stack || e}`);
    Fail(res, 500, "internal", "Unexpected error");
    return;
  }
  const code =
    status === 401
      ? "unauthorized"
      : status === 403
        ? "forbidden"
        : status === 404
          ? "not_found"
          : status === 409
            ? "conflict"
            : "invalid";
  Fail(res, status, code, e?.message || "Request failed");
};

/** Integer query parameter within [min, max], or the fallback. */
export const IntParam = (
  value: unknown,
  fallback: number,
  min: number,
  max: number,
): number => {
  const n = Number(value);
  if (!Number.isInteger(n)) return fallback;
  return Math.min(max, Math.max(min, n));
};

export const StringParam = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() ? value.trim() : undefined;
