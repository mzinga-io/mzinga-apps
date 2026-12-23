/**
 * Who can open the API documentation page and where it is. Used by the server and by
 * the menu of the admin UI: keep it free of Node imports.
 */
export const API_DOCS_PATH = "/api-docs";

const hasRole = (user: unknown, role: string): boolean => {
  const roles = (user as { roles?: unknown } | null | undefined)?.roles;
  return Array.isArray(roles) && roles.includes(role);
};

export const ApiDocsAccess = {
  /** Admins and editors. */
  CanOpen: (user: unknown): boolean =>
    hasRole(user, "admin") || hasRole(user, "editor"),
  /** The management API answers admins only, so only they get its description. */
  CanUseManagementApi: (user: unknown): boolean => hasRole(user, "admin"),
};
