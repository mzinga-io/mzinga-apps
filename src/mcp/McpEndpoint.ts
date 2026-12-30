import { createMcpHandler } from "@modelcontextprotocol/server";
import { toNodeHandler } from "@modelcontextprotocol/node";
import type { Response } from "express";
import type { Endpoint } from "mzinga/config";
import type { PayloadRequest } from "mzinga/types";
import {
  API_CLIENT_STRATEGY_ID,
  API_CLIENTS_SLUG,
} from "../utils/ApiClientKeys";
import { MZingaLogger } from "../utils/MZingaLogger";
import type { ServeMode } from "../utils/ServeMode";
import { ASSISTANT_NAME } from "./AdministrationChanges";
import { AddAdministrationTools } from "./AdministrationTools";
import { DescribeApi } from "./ApiStructure";
import { AddHelpTools } from "./HelpTools";
import { MCP_PATH, McpSettings } from "./McpSettings";
import { type BackofficeCaller, CreateBackofficeServer } from "./McpServers";
import { AddOperationTools } from "./OperationTools";
import { AddPipelineTools } from "./PipelineTools";
import { AddRecordTools } from "./RecordTools";
import {
  AssistantTokenOf,
  CallerWithToken,
  SignInEndpoints,
} from "./signin/SignInEndpoints";
import { Challenge } from "./signin/SignInMetadata";
import type { ReadDocument } from "./signin/AssistantClient";
import { GetSignInStore, type SignInStore } from "./signin/SignInStore";

const fail = (res: Response, status: number, message: string) =>
  res
    .status(status)
    .json({ jsonrpc: "2.0", id: null, error: { code: -32000, message } });

const roleIds = (roles: unknown): string[] =>
  (Array.isArray(roles) ? roles : [])
    .map((role) => (typeof role === "string" ? role : role?.id))
    .filter(Boolean);

/**
 * The token of an assistant that a person connected, or the key of an API
 * client. A login cookie isn't enough: any web page can make a browser send it.
 */
const callerOf = async (
  req: PayloadRequest,
  res: Response,
  store: SignInStore,
): Promise<BackofficeCaller | null> => {
  const withToken = Boolean(AssistantTokenOf(req));
  const person = withToken ? await CallerWithToken(req, store) : null;
  if (person) {
    const { assistant, user } = person;
    // From here on the request is the person's, whatever else it brought.
    req.user = user;
    (req as any)[ASSISTANT_NAME] = assistant.name;
    return {
      id: `assistant:${assistant.id}`,
      name: assistant.name,
      person: user.email || String(user.id),
      roles: roleIds(user.roles),
      level: assistant.level,
    };
  }
  const user = req.user as any;
  if (
    withToken ||
    user?.collection !== API_CLIENTS_SLUG ||
    user._strategy !== API_CLIENT_STRATEGY_ID
  ) {
    res.set("WWW-Authenticate", Challenge(req.payload.config, withToken));
    fail(
      res,
      401,
      `Sign in, or send the key of an API client: Authorization: ${API_CLIENTS_SLUG} API-Key <key>`,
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

/** `/api/mcp`, when this process has the MCP server. */
export const McpEndpoints = (
  mode: ServeMode,
  env: Record<string, string | undefined>,
  storeOf: (req: PayloadRequest) => SignInStore = (req) =>
    GetSignInStore(req.payload as any),
  readClient?: ReadDocument,
): Endpoint[] => {
  if (!McpSettings.IsOn(mode, env)) {
    return [];
  }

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
    const caller = await callerOf(req, res, storeOf(req));
    if (caller) {
      await serve(req, res, () =>
        CreateBackofficeServer(
          () => DescribeApi(req),
          caller,
          (server) => {
            AddHelpTools(server, req);
            AddRecordTools(server, req, caller);
            AddOperationTools(server, req, caller);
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
    ...SignInEndpoints({ store: storeOf, read: readClient }),
    { path: MCP_PATH, method: "post", handler: handle(post) },
    { path: MCP_PATH, method: "get", handler: handle(notAllowed) },
    { path: MCP_PATH, method: "delete", handler: handle(notAllowed) },
  ];
};
