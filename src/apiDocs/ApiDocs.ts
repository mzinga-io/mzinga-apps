import express from "express";
import type { Express, NextFunction, Request, Response } from "express";
import type { Payload } from "mzinga";
import { getAbsoluteFSPath } from "swagger-ui-dist";
import { MANAGEMENT_PREFIX } from "../management/ManagementApi";
import { RequireLiveAccount } from "../accounts/AccountExpiry";
import { RequireOpenSession } from "../sessions/Sessions";
import { APIKeyUtils } from "../utils/APIKeyUtils";
import { API_DOCS_PATH, ApiDocsAccess } from "./ApiDocsAccess";

// The only files of swagger-ui-dist the page needs: its sample page and source maps
// aren't served.
const ASSETS = [
  "swagger-ui.css",
  "swagger-ui-bundle.js",
  "swagger-ui-standalone-preset.js",
];

const page = (title: string, head: string, body: string) => `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>${title}</title>
    <link rel="icon" href="/assets/favicon.svg">
    ${head}
  </head>
  <body>
    ${body}
  </body>
</html>
`;

const docsPage = page(
  "API documentation",
  `<link rel="stylesheet" href="${API_DOCS_PATH}/swagger-ui.css">
    <style>body { margin: 0; }</style>`,
  `<div id="swagger-ui"></div>
    <script src="${API_DOCS_PATH}/swagger-ui-bundle.js"></script>
    <script src="${API_DOCS_PATH}/swagger-ui-standalone-preset.js"></script>
    <script src="${API_DOCS_PATH}/init.js"></script>`,
);

/** The descriptions the user can choose from. */
export const DescriptionsFor = (user: unknown, apiRoute: string) => [
  { name: "Content API", url: `${apiRoute}/openapi.json` },
  ...(ApiDocsAccess.CanUseManagementApi(user)
    ? [
        {
          name: "Management API",
          url: `${apiRoute}${MANAGEMENT_PREFIX}/openapi.json`,
        },
      ]
    : []),
];

const initScript = (user: unknown, apiRoute: string) =>
  `window.ui = SwaggerUIBundle(Object.assign(${JSON.stringify({
    dom_id: "#swagger-ui",
    urls: DescriptionsFor(user, apiRoute),
    layout: "StandaloneLayout",
    deepLinking: true,
    docExpansion: "none",
    filter: true,
    // Swagger UI would send the description to validator.swagger.io.
    validatorUrl: null,
  })}, { presets: [SwaggerUIBundle.presets.apis, SwaggerUIStandalonePreset] }));\n`;

/** Everything comes from this server; requests also go to its public address. */
const contentSecurityPolicy = (serverURL: string) => {
  let origin = "";
  try {
    origin = ` ${new URL(serverURL).origin}`;
  } catch {
    // Not set: the page's own address is enough.
  }
  return [
    "default-src 'none'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    `connect-src 'self'${origin}`,
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join("; ");
};

/**
 * Swagger UI on /api-docs, for logged-in admins and editors. Its requests use the
 * session of the browser, so they do what that user is allowed to do.
 *
 * Call it after `payload.init`, which prepares the authentication.
 */
export const RegisterApiDocs = (
  app: Express,
  payload: Pick<Payload, "authenticate" | "config">,
) => {
  const { routes, serverURL } = payload.config;
  const csp = contentSecurityPolicy(serverURL);
  const router = express.Router();

  router.use((_req: Request, res: Response, next: NextFunction) => {
    res.set({
      // What it shows depends on the user.
      "Cache-Control": "private, no-store",
      "Content-Security-Policy": csp,
      "Referrer-Policy": "same-origin",
      "X-Content-Type-Options": "nosniff",
    });
    next();
  });
  router.use(payload.authenticate);
  router.use(APIKeyUtils.RequireEnabledAPIKey);
  router.use(RequireLiveAccount);
  router.use(RequireOpenSession);
  router.use((req: Request, res: Response, next: NextFunction) => {
    const { user } = req as Request & { user?: unknown };
    if (ApiDocsAccess.CanOpen(user)) {
      return next();
    }
    if (user) {
      return res
        .status(403)
        .send(
          page(
            "Not allowed",
            "",
            "<p>Only admins and editors can see the API documentation.</p>",
          ),
        );
    }
    return res
      .status(401)
      .send(
        page(
          "Login needed",
          "",
          `<p>The API documentation needs a login. <a href="${routes.admin}/login">Log in to the backoffice</a>, then open this page again.</p>`,
        ),
      );
  });

  router.get("/", (_req: Request, res: Response) => {
    res.type("html").send(docsPage);
  });
  router.get("/init.js", (req: Request, res: Response) => {
    const { user } = req as Request & { user?: unknown };
    res.type("application/javascript").send(initScript(user, routes.api));
  });
  for (const file of ASSETS) {
    router.get(`/${file}`, (_req: Request, res: Response) => {
      res.sendFile(file, {
        root: getAbsoluteFSPath(),
        cacheControl: false,
        headers: { "Cache-Control": "private, max-age=3600" },
      });
    });
  }
  app.use(API_DOCS_PATH, router);
};
