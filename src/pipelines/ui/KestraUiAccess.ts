/**
 * Where the backoffice serves Kestra's pages and who may open them (K13). Also
 * used in the admin UI: keep it free of Node imports.
 */
export const KESTRA_UI_PATH = "/kestra";
/** The help page for JSONata. */
export const JSONATA_HELP_PATH = "/assets/help/jsonata.html";

/** Must match FLOW_NAMESPACE, which can't be imported in the browser. */
const NAMESPACE = "mzinga.pipelines";

const hasRole = (user: unknown, role: string): boolean => {
  const roles = (user as { roles?: unknown } | null | undefined)?.roles;
  return Array.isArray(roles) && roles.includes(role);
};

export const KestraUiAccess = {
  /** Never a custom role: Kestra itself has no access rights per pipeline. */
  CanOpen: (user: unknown): boolean =>
    hasRole(user, "admin") || hasRole(user, "pipelines-admin"),
  PipelinePath: (id: string | number): string =>
    `${KESTRA_UI_PATH}/ui/main/flows/edit/${NAMESPACE}/${encodeURIComponent(String(id))}/executions`,
};
