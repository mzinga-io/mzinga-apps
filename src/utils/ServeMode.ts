/**
 * What a Mzinga process serves (decision RT2). One image, three deployments:
 *
 * | Mode         | Admin UI | REST | GraphQL | Management API | WebSockets |
 * |--------------|----------|------|---------|----------------|------------|
 * | `backoffice` | yes      | yes  | yes     | yes            | no         |
 * | `api`        | no       | yes  | yes     | no             | no         |
 * | `realtime`   | no       | no   | no      | no             | yes        |
 *
 * `MZINGA_MODE` chooses it; the default is `backoffice`, which is what a single
 * local process or Docker Compose expects. Health probes are served in every mode.
 *
 * Also bundled in the admin UI (through mzinga.config.ts): keep it free of Node imports.
 */
export const SERVE_MODES = ["backoffice", "api", "realtime"] as const;
export type ServeMode = (typeof SERVE_MODES)[number];

export const SERVE_MODE_ENV = "MZINGA_MODE";

export const ServeModes = {
  /** Reads `MZINGA_MODE`. Throws on an unknown value, so a typo stops the process at start. */
  Get(env: Record<string, string | undefined> = process.env): ServeMode {
    const raw = (env[SERVE_MODE_ENV] || "").trim().toLowerCase();
    if (!raw) return "backoffice";
    if ((SERVE_MODES as readonly string[]).includes(raw))
      return raw as ServeMode;
    throw new Error(
      `${SERVE_MODE_ENV}="${env[SERVE_MODE_ENV]}" is not valid: use ${SERVE_MODES.join(", ")}`,
    );
  },
  /** Admin UI and the endpoints only the admin UI uses (`/api/admin/*`). */
  ServesAdmin: (mode: ServeMode): boolean => mode === "backoffice",
  /** `/api/management/v1`. */
  ServesManagementApi: (mode: ServeMode): boolean => mode === "backoffice",
  /** REST and GraphQL on the public HTTP port. */
  ServesHttpApi: (mode: ServeMode): boolean => mode !== "realtime",
  /** Socket.IO. */
  ServesRealtime: (mode: ServeMode): boolean => mode === "realtime",
};
