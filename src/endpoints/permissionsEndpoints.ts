import type { Response } from "express";
import type { Endpoint } from "mzinga/config";
import type { PayloadRequest } from "mzinga/types";
import { AccessRulesRegistry } from "../utils/AccessRulesRegistry";
import { PermissionsMatrix } from "../utils/PermissionsMatrix";

const fail = (res: Response, status: number, message: string) =>
  res.status(status).json({ errors: [{ message }] });

const queryValue = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() ? value.trim() : undefined;

/**
 * GET /api/admin/permissions[?role=<role>][&collection=<slug>]
 * Effective permissions per role, computed from the running config and the
 * enabled access rules. Admins only (users or API clients with the `admin`
 * role). Read-only.
 */
export const getPermissions = async (req: PayloadRequest, res: Response) => {
  res.set("Cache-Control", "no-store");
  if (!req.user) {
    fail(res, 401, "Unauthorized");
    return;
  }
  if (!req.user.roles?.includes("admin")) {
    fail(res, 403, "Forbidden");
    return;
  }
  const role = queryValue(req.query?.role);
  const collection = queryValue(req.query?.collection);
  if (role && !PermissionsMatrix.IsValidRoleName(role)) {
    fail(res, 400, `"${role}" isn't a valid role name.`);
    return;
  }
  if (collection && !req.payload.collections?.[collection]) {
    fail(res, 404, `Unknown collection "${collection}".`);
    return;
  }
  try {
    const matrix = await PermissionsMatrix.Compute(
      req,
      { role, collection, rules: AccessRulesRegistry.Rules() },
      process.env as { [key: string]: string },
    );
    res.status(200).json(matrix);
  } catch (error) {
    req.payload.logger?.error(`[PERMISSIONS] Matrix failed: ${error}`);
    fail(res, 500, "The permissions matrix couldn't be computed.");
  }
};

export const permissionsEndpoints: Endpoint[] = [
  {
    path: "/admin/permissions",
    method: "get",
    handler: getPermissions as any,
  },
];
