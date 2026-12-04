import type { EnvConfig } from "../types";

export const RolesUtils = {
  /**
   * Role options for the users `roles` field: the roles in
   * `PAYLOAD_PUBLIC_ADDITIONAL_ROLES` (comma-separated), then the default
   * roles. Values are trimmed; empty values and duplicates are dropped, so a
   * tenant that already lists a built-in role (e.g. `editor`) keeps working.
   */
  GetRolesFieldOptions(env: EnvConfig, defaultRoles: string[]): string[] {
    const additionalRolesFromEnv = env?.["PAYLOAD_PUBLIC_ADDITIONAL_ROLES"];
    const roles = (additionalRolesFromEnv ? additionalRolesFromEnv.split(",") : [])
      .concat(defaultRoles || [])
      .map((r) => r.trim())
      .filter(Boolean);
    return Array.from(new Set(roles));
  },
};
