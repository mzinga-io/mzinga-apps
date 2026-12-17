import { APIError } from "mzinga/errors";
import type { FieldHook } from "mzinga/types";
import { MZingaLogger } from "./MZingaLogger";
import { RolesRegistry } from "./RolesRegistry";

export const RolesUtils = {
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
    const unknown = roles.filter((r) => !RolesRegistry.IsKnown(r));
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
