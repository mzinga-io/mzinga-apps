import type { Response } from "express";
import type { Endpoint } from "mzinga/config";
import type { PayloadRequest } from "mzinga/types";
import {
  BUILT_IN_ROLES,
  ROLES_SLUG,
  RoleCapabilities,
  RoleCapability,
} from "../utils/RolesRegistry";
import {
  Fail,
  MANAGEMENT_PREFIX,
  RequireAdmin,
  SendError,
} from "./ManagementApi";

/**
 * Roles, read-only (implementation plan Phase 5). Roles are still created and
 * changed in the backoffice or through /api/roles.
 */
const ROLES = `${MANAGEMENT_PREFIX}/roles`;

export const CAPABILITIES: RoleCapability[] = [
  "adminPanel",
  "contentWrite",
  "apiKeySelfService",
  "auditRead",
  "pipelines",
];

type RoleDoc = {
  id: string;
  label?: string;
  description?: string;
  builtIn?: boolean;
  updatedAt?: string;
} & Partial<RoleCapabilities>;

/** Built-in roles take their capabilities from the code, not the database. */
export const RoleView = (doc: RoleDoc) => {
  const builtIn = BUILT_IN_ROLES[doc.id];
  const source = builtIn ? builtIn.capabilities : doc;
  return {
    id: doc.id,
    label: doc.label || builtIn?.label || doc.id,
    description: doc.description || builtIn?.description || null,
    builtIn: Boolean(builtIn),
    capabilities: Object.fromEntries(
      CAPABILITIES.map((c) => [c, source[c] === true]),
    ) as RoleCapabilities,
  };
};

export const listRoles = async (req: PayloadRequest, res: Response) => {
  if (!RequireAdmin(req, res)) return;
  try {
    const result = await req.payload.find({
      collection: ROLES_SLUG,
      depth: 0,
      pagination: false,
      sort: "id",
      user: req.user,
      overrideAccess: false,
    } as any);
    const docs = (result?.docs || []) as unknown as RoleDoc[];
    const known = new Set(docs.map((d) => d.id));
    // Built-in roles not seeded yet still exist.
    const missing = Object.keys(BUILT_IN_ROLES)
      .filter((id) => !known.has(id))
      .map((id) => ({ id }));
    res.status(200).json({
      docs: [...docs, ...missing]
        .map(RoleView)
        .sort((a, b) => a.id.localeCompare(b.id)),
      capabilities: CAPABILITIES,
    });
  } catch (error) {
    SendError(req, res, error);
  }
};

export const getRole = async (req: PayloadRequest, res: Response) => {
  if (!RequireAdmin(req, res)) return;
  try {
    const id = String(req.params.id);
    const doc = (await req.payload.findByID({
      collection: ROLES_SLUG,
      id,
      depth: 0,
      user: req.user,
      overrideAccess: false,
      disableErrors: true,
    } as any)) as unknown as RoleDoc | null;
    if (!doc && !BUILT_IN_ROLES[id]) {
      Fail(res, 404, "not_found", "Role not found");
      return;
    }
    res.status(200).json(RoleView(doc || { id }));
  } catch (error) {
    SendError(req, res, error);
  }
};

export const rolesEndpoints: Endpoint[] = [
  { path: ROLES, method: "get", handler: listRoles },
  { path: `${ROLES}/:id`, method: "get", handler: getRole },
];
