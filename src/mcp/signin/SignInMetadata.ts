import type { Express, NextFunction, Request, Response } from "express";
import type { SanitizedConfig } from "mzinga/config";
import { MCP_PATH } from "../McpSettings";
import { ASSISTANT_PATH } from "./SignInModel";

// Loaded by the server before Mzinga's configuration: import no collection here.
export const AUTHORIZE_PATH = "/mcp/authorize";
export const TOKEN_PATH = "/mcp/token";
export const REVOKE_PATH = "/mcp/revoke";
const RESOURCE_METADATA = "/.well-known/oauth-protected-resource";
const SERVER_METADATA = "/.well-known/oauth-authorization-server";

export type Config = Pick<SanitizedConfig, "serverURL" | "routes">;

export const IssuerOf = ({ serverURL }: Config) => new URL(serverURL).origin;
const apiOf = (config: Config) => `${IssuerOf(config)}${config.routes.api}`;
export const ResourceOf = (config: Config) => `${apiOf(config)}${MCP_PATH}`;

/** For a request without a valid token: where the sign-in starts. */
export const Challenge = (config: Config, invalid: boolean): string =>
  `Bearer ${invalid ? 'error="invalid_token", ' : ""}resource_metadata="${IssuerOf(config)}${RESOURCE_METADATA}${config.routes.api}${MCP_PATH}"`;

/**
 * RFC 9728 and RFC 8414: how an assistant finds the sign-in. Before the admin
 * pages, so the configuration is read later.
 */
export const RegisterSignInMetadata = (
  app: Express,
  configOf: () => Config | undefined,
  { api, admin } = { api: "/api", admin: "/admin" },
): void => {
  const send =
    (document: (config: Config) => object) =>
    (_req: Request, res: Response) => {
      const config = configOf();
      if (!config) {
        res.status(503).send("Starting");
        return;
      }
      res.set({
        "Access-Control-Allow-Origin": "*",
        "Cache-Control": "public, max-age=300",
      });
      res.json(document(config));
    };
  const resource = send((config) => ({
    resource: ResourceOf(config),
    authorization_servers: [IssuerOf(config)],
    bearer_methods_supported: ["header"],
    resource_name: "Mzinga",
  }));
  app.get(RESOURCE_METADATA, resource);
  app.get(`${RESOURCE_METADATA}${api}${MCP_PATH}`, resource);
  app.get(
    SERVER_METADATA,
    send((config) => ({
      issuer: IssuerOf(config),
      authorization_endpoint: `${apiOf(config)}${AUTHORIZE_PATH}`,
      token_endpoint: `${apiOf(config)}${TOKEN_PATH}`,
      revocation_endpoint: `${apiOf(config)}${REVOKE_PATH}`,
      response_types_supported: ["code"],
      response_modes_supported: ["query"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["none"],
      revocation_endpoint_auth_methods_supported: ["none"],
      client_id_metadata_document_supported: true,
      authorization_response_iss_parameter_supported: true,
    })),
  );
  // Nobody may show the question inside another page and catch the click.
  app.use(
    `${admin}${ASSISTANT_PATH}`,
    (_req: Request, res: Response, next: NextFunction) => {
      res.set({
        "Content-Security-Policy": "frame-ancestors 'none'",
        "X-Frame-Options": "DENY",
        "Referrer-Policy": "no-referrer",
      });
      next();
    },
  );
};
