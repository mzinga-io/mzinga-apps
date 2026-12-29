import type { ServeMode } from "../utils/ServeMode";

/**
 * Settings of the MCP servers (decisions MCP1 to MCP8). Also bundled in the
 * admin UI, through the API clients: keep it free of Node imports.
 */
export const MCP_PATH = "/mcp";

export type McpServerKind = "public" | "backoffice";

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
  /**
   * The server this process has, if any: the public one next to the frontend
   * API, the other one in the backoffice. Both are off by default (MCP4).
   */
  ServerFor(mode: ServeMode, env: Env): McpServerKind | null {
    if (mode === "api") {
      return isOn(env.MCP_PUBLIC_ENABLED) ? "public" : null;
    }
    if (mode === "backoffice") {
      return isOn(env.MCP_BACKOFFICE_ENABLED) ? "backoffice" : null;
    }
    return null;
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
