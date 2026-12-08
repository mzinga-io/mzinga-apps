import { APIError } from "mzinga/errors";
import type { FieldHook } from "mzinga/types";
import type { EnvConfig } from "../types";
import { MZingaLogger } from "./MZingaLogger";
import { RolesRegistry } from "./RolesRegistry";

const loadEnv = (): { [key: string]: string } => {
  const _w = typeof window !== "undefined" ? window : process;
  return (_w as any)._env_ || (_w as any).env || {};
};

export const RolesUtils = {
  /**
   * Role options for the users `roles` field: the roles in
   * `PAYLOAD_PUBLIC_ADDITIONAL_ROLES` (comma-separated), then the default
   * roles. Values are trimmed; empty values and duplicates are dropped, so a
   * tenant that already lists a built-in role (e.g. `editor`) keeps working.
   *
   * @deprecated Roles are records in the `roles` collection; use
   * RolesRegistry.Known().
   */
  GetRolesFieldOptions(env: EnvConfig, defaultRoles: string[]): string[] {
    const additionalRolesFromEnv = env?.["PAYLOAD_PUBLIC_ADDITIONAL_ROLES"];
    const roles = (additionalRolesFromEnv ? additionalRolesFromEnv.split(",") : [])
      .concat(defaultRoles || [])
      .map((r) => r.trim())
      .filter(Boolean);
    return Array.from(new Set(roles));
  },

  /** Roles named in a custom entity definition's `accessByRoles` (own and `extends`). */
  GetUsedRoles(definition: any): string[] {
    const used = [definition?.accessByRoles, definition?.extends?.accessByRoles]
      .filter(Boolean)
      .flatMap((byRoles) => Object.values(byRoles))
      .filter(Array.isArray)
      .flat()
      .filter((r) => typeof r === "string" && r);
    return Array.from(new Set(used as string[]));
  },

  /**
   * `beforeValidate` hook for `roles` relationship fields. Requests made by a
   * signed-in caller (API, backoffice) are refused when they name a role that
   * doesn't exist. Writes without a caller (SSO role sync, seeds) drop unknown
   * roles with a warning instead, so a role the identity provider knows but
   * Mzinga doesn't never blocks a login.
   */
  FilterKnownRoles: (({ value, req, originalDoc }) => {
    if (!Array.isArray(value)) {
      return value;
    }
    const roles = Array.from(
      new Set(
        value
          .map((r) => (r && typeof r === "object" ? (r as any).id : r))
          .filter((r) => typeof r === "string" && r),
      ),
    ) as string[];
    const env = loadEnv();
    const unknown = roles.filter((r) => !RolesRegistry.IsKnown(r, env));
    if (!unknown.length) {
      return roles;
    }
    if (req?.user) {
      throw new APIError(
        `Unknown role(s): ${unknown.join(", ")}. Create them in Admin > Roles first.`,
        400,
      );
    }
    MZingaLogger.Instance?.warn(
      `[ROLES] Ignoring unknown role(s): ${unknown.join(", ")}`,
    );
    const known = roles.filter((r) => !unknown.includes(r));
    if (known.length) {
      return known;
    }
    return Array.isArray(originalDoc?.roles) && originalDoc.roles.length
      ? originalDoc.roles
      : ["public"];
  }) as FieldHook,
};
