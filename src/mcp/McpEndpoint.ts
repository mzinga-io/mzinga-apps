import { createMcpHandler } from "@modelcontextprotocol/server";
import { toNodeHandler } from "@modelcontextprotocol/node";
import type { OpenAPIDocument } from "@mzinga/openapi";
import type { Response } from "express";
import type { Endpoint } from "mzinga/config";
import type { PayloadRequest } from "mzinga/types";
import {
  API_CLIENT_STRATEGY_ID,
  API_CLIENTS_SLUG,
} from "../utils/ApiClientKeys";
import { MZingaLogger } from "../utils/MZingaLogger";
import type { ServeMode } from "../utils/ServeMode";
import { AddAdministrationTools } from "./AdministrationTools";
import { DescribeApi } from "./ApiStructure";
import { AddHelpTools } from "./HelpTools";
import { MCP_PATH, McpSettings } from "./McpSettings";
import {
  type BackofficeCaller,
  CreateBackofficeServer,
  CreatePublicServer,
} from "./McpServers";
import { AddPipelineTools } from "./PipelineTools";

/** The public description is the same for everyone: made once in this time. */
export const PUBLIC_DESCRIPTION_MS = 10_000;

const fail = (res: Response, status: number, message: string) =>
  res
    .status(status)
    .json({ jsonrpc: "2.0", id: null, error: { code: -32000, message } });

const roleIds = (roles: unknown): string[] =>
  (Array.isArray(roles) ? roles : [])
    .map((role) => (typeof role === "string" ? role : role?.id))
    .filter(Boolean);

/**
 * Only the key of an API client. A login cookie isn't enough: any web page can
 * make a browser send it.
 */
const callerOf = (
  req: PayloadRequest,
  res: Response,
): BackofficeCaller | null => {
  const user = req.user as any;
  if (
    user?.collection !== API_CLIENTS_SLUG ||
    user._strategy !== API_CLIENT_STRATEGY_ID
  ) {
    res.set("WWW-Authenticate", `${API_CLIENTS_SLUG} realm="mzinga"`);
    fail(
      res,
      401,
      `Send the key of an API client: Authorization: ${API_CLIENTS_SLUG} API-Key <key>`,
    );
    return null;
  }
  const level = McpSettings.LevelOf(user);
  if (!McpSettings.Allows(level, "read")) {
    fail(
      res,
      403,
      "This API client has no access through MCP. An admin can give it in the backoffice.",
    );
    return null;
  }
  return {
    id: String(user.id),
    name: user.name || String(user.id),
    roles: roleIds(user.roles),
    level,
  };
};

const onerror = (error: Error) =>
  MZingaLogger.Instance?.warn(`[MCP] ${error?.message || error}`);

const serve = async (
  req: PayloadRequest,
  res: Response,
  create: Parameters<typeof createMcpHandler>[0],
) => {
  // Everything is known for this request, and any pod can answer the next one.
  const handler = createMcpHandler(create, {
    // Nobody can keep a connection open to wait for news.
    maxSubscriptions: 0,
    onerror,
  });
  try {
    await toNodeHandler(handler, { onerror })(req as any, res as any, req.body);
  } finally {
    await handler.close();
  }
};

/** `/api/mcp`, when this process has an MCP server. */
export const McpEndpoints = (
  mode: ServeMode,
  env: Record<string, string | undefined>,
): Endpoint[] => {
  const kind = McpSettings.ServerFor(mode, env);
  if (!kind) {
    return [];
  }
  let publicDescription: Promise<OpenAPIDocument> | null = null;
  let publicUntil = 0;
  const describePublic = (req: PayloadRequest) => {
    if (!publicDescription || Date.now() >= publicUntil) {
      publicUntil = Date.now() + PUBLIC_DESCRIPTION_MS;
      publicDescription = DescribeApi(req, "anonymous");
      publicDescription.catch(() => {
        publicDescription = null;
      });
    }
    return publicDescription;
  };

  const post = async (req: PayloadRequest, res: Response) => {
    res.set("Cache-Control", "no-store");
    const origin = req.headers?.origin;
    if (
      origin &&
      !McpSettings.AllowedOrigins(env, req.payload.config.serverURL).includes(
        origin,
      )
    ) {
      fail(res, 403, "This origin isn't allowed");
      return;
    }
    if (kind === "public") {
      // Credentials are ignored: everyone gets the anonymous view (MCP7).
      await serve(req, res, () =>
        CreatePublicServer(() => describePublic(req)),
      );
      return;
    }
    const caller = callerOf(req, res);
    if (caller) {
      await serve(req, res, () =>
        CreateBackofficeServer(
          () => DescribeApi(req, "same"),
          caller,
          (server) => {
            AddHelpTools(server, req);
            AddAdministrationTools(server, req, caller);
            AddPipelineTools(server, req, caller);
          },
        ),
      );
    }
  };
  // No sessions, so nothing to listen to or to end.
  const notAllowed = (_req: PayloadRequest, res: Response) => {
    res.set({ Allow: "POST", "Cache-Control": "no-store" });
    fail(res, 405, "Method not allowed");
  };
  const handle =
    (handler: (req: PayloadRequest, res: Response) => unknown) =>
    async (req: any, res: any, next: any) => {
      try {
        await handler(req, res);
      } catch (error) {
        next(error);
      }
    };
  return [
    { path: MCP_PATH, method: "post", handler: handle(post) },
    { path: MCP_PATH, method: "get", handler: handle(notAllowed) },
    { path: MCP_PATH, method: "delete", handler: handle(notAllowed) },
  ];
};
