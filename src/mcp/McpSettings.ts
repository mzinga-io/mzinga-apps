import type { ServeMode } from "../utils/ServeMode";

/**
 * Settings of the MCP server (decisions MCP1 to MCP11). Also bundled in the
 * admin UI, through the API clients: keep it free of Node imports.
 */
export const MCP_PATH = "/mcp";

/** What an API client may do through MCP, on top of its roles (MCP5). */
export const MCP_LEVELS = [
  "none",
  "read",
  "content",
  "administration",
] as const;
export type McpLevel = (typeof MCP_LEVELS)[number];

type Env = Record<string, string | undefined>;

const isOn = (value: string | undefined): boolean =>
  ["true", "1"].includes((value || "").trim().toLowerCase());

export const McpSettings = {
  /** Only in the backoffice, and off by default (MCP4, MCP11). */
  IsOn(mode: ServeMode, env: Env): boolean {
    return mode === "backoffice" && McpSettings.IsEnabled(env);
  },

  /** The switch alone: the browser doesn't know the mode. */
  IsEnabled(env: Env | null | undefined): boolean {
    return isOn(String(env?.MCP_BACKOFFICE_ENABLED ?? ""));
  },

  /** Web pages that may call the server: Mzinga's own address and MCP_ALLOWED_ORIGINS. */
  AllowedOrigins(env: Env, serverURL?: string): string[] {
    return [serverURL, ...(env.MCP_ALLOWED_ORIGINS || "").split(",")]
      .map((value) => {
        try {
          return new URL((value || "").trim()).origin;
        } catch {
          return "";
        }
      })
      .filter((origin) => origin && origin !== "null");
  },

  /** A client without the setting, or with an unknown one, has no access. */
  LevelOf(client: { mcpAccess?: unknown } | null | undefined): McpLevel {
    const level = client?.mcpAccess as McpLevel;
    return MCP_LEVELS.includes(level) ? level : "none";
  },

  Allows(level: McpLevel, needed: McpLevel): boolean {
    return MCP_LEVELS.indexOf(level) >= MCP_LEVELS.indexOf(needed);
  },
};
