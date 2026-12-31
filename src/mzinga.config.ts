import { loader } from "@monaco-editor/react";
import { AdminBundler } from "./admin/AdminBundler";
import { mongooseAdapter } from "@mzinga/db-mongodb";
import { slateEditor } from "@mzinga/richtext-slate";
import { buildConfig, Config } from "mzinga/config";
import type { SanitizedCollectionConfig } from "mzinga/types";
import { collections } from "./collections";
import { Slugs } from "./collections/Slugs";
import AdministerInstance from "./components/AdministerInstance";
import ConfigRefresh from "./components/ConfigRefresh";
import ConfirmPrivileged from "./components/ConfirmPrivileged";
import RestartPending from "./components/RestartPending";
import Avatar from "./components/Avatar";
import PoweredByMzinga from "./components/PoweredByMzinga";
import UnauthorizedUploadField from "./components/fields/UnauthorizedUploadField";
import Icon from "./components/graphics/Icon";
import Logo from "./components/graphics/Logo";
import ConnectAssistantView from "./components/views/ConnectAssistantView";
import ConnectSystemView from "./components/views/ConnectSystemView";
import LoginView from "./components/views/LoginView";
import SessionsNavLink from "./components/views/SessionsNavLink";
import SessionsView from "./components/views/SessionsView";
import SecondStepView from "./components/views/SecondStepView";
import { RequireLiveAccount } from "./accounts/AccountExpiry";
import {
  AttachPrivilegedHooks,
  TrackPrivileged,
} from "./privileged/PrivilegedAccess";
import { RequireOpenSession } from "./sessions/Sessions";
import { SESSIONS_PATH } from "./sessions/SessionModel";
import { SecondStepMutations } from "./secondStep/SecondStep";
import { SECOND_STEP_PATH } from "./secondStep/SecondStepModel";
import { CONNECT_PATH } from "./pipelines/setup/SetupGuides";
import ApiDocsNavLink from "./components/views/ApiDocsNavLink";
import PermissionsNavLink from "./components/views/PermissionsNavLink";
import PermissionsView from "./components/views/PermissionsView";
import { ConfigLoader } from "./configs/ConfigLoader";
import { permissionsEndpoints } from "./endpoints/permissionsEndpoints";
import { deliveriesEndpoints } from "./management/deliveriesEndpoints";
import { entitiesEndpoints } from "./management/entitiesEndpoints";
import { eventSubscriptionsEndpoints } from "./management/eventSubscriptionsEndpoints";
import { openApiEndpoints } from "./management/openapi";
import { McpEndpoints } from "./mcp/McpEndpoint";
import { TakeAssistantToken } from "./mcp/signin/SignInEndpoints";
import { ASSISTANT_PATH } from "./mcp/signin/SignInModel";
import { EventContextMiddleware } from "./events/EventContext";
import { APIKeyUtils } from "./utils/APIKeyUtils";
import { CollectionCatalog } from "./utils/CollectionCatalog";
import { ConfigUtils } from "./utils/ConfigUtils";
import { EnvUtils } from "./utils/EnvUtils";
import { MZingaLogger } from "./utils/MZingaLogger";
import { AttachAuditHooks } from "./audit/AuditHooks";
import { AdminConfigState } from "./customizations/AdminConfigState";
import { PublishByLanguage } from "./publishing/PublishingCollections";
import { WithPublishByLanguage } from "./publishing/PublishingDatabase";
import { LeaveOutRemovedFields } from "./removedFields/RemovedFields";
import { WithoutRemovedFieldsInQueries } from "./removedFields/RemovedFieldsInQueries";
import { LoadCustomCollections } from "./customizations/ServerCustomCollections";
import {
  CUSTOM_COLLECTIONS_PATH,
  customCollectionsEndpoints,
} from "./endpoints/customCollectionsEndpoints";
import {
  IsLiveRegistrationEnabled,
  SetCustomEntityTransforms,
  SplitCustomEntities,
} from "./customizations/LiveCustomEntities";
import { auditLogEndpoints } from "./management/auditLogEndpoints";
import { rolesEndpoints } from "./management/rolesEndpoints";
import { instancesEndpoints } from "./management/instancesEndpoints";
import { ServeModes } from "./utils/ServeMode";
import { realtimeIdentityEndpoints } from "./realtime/IdentityEndpoint";
// Kept as require: this file is also bundled in the admin UI, where "path" is replaced.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const path = require("path");
const { Env, Meta } = new ConfigLoader().Load();
// What this process serves (RT2): the api and realtime modes get no admin UI and no management API.
const serveMode = ServeModes.Get();
const corsConfigs = Env.CORS_CONFIGS || "";
const csrfConfigs = Env.CSRF_CONFIGS || "";
const utils = new ConfigUtils(collections, null, { UnauthorizedUploadField });
const MONGODB_URI = Env.MONGODB_URI || "";
const POSTGRES_URI = Env.POSTGRES_URI || "";
const PAYLOAD_PUBLIC_SERVER_URL =
  Env.PAYLOAD_PUBLIC_SERVER_URL || "http://localhost:3000";
loader.config({
  paths: {
    vs: `${PAYLOAD_PUBLIC_SERVER_URL}/monaco-editor/min/vs`,
  },
});
const isReadPreferenceSecondary = () => {
  return MONGODB_URI.indexOf("readPreference=secondary") > -1;
};
// Mzinga 2.0 supports MongoDB only (D5): fail at startup instead of
// connecting to a database that would be empty.
if (POSTGRES_URI && !MONGODB_URI) {
  throw new Error(
    "POSTGRES_URI is set but PostgreSQL is no longer supported (Mzinga 2.0 uses MongoDB only): set MONGODB_URI",
  );
}
const dbConfig = {
  db: WithoutRemovedFieldsInQueries(
    WithPublishByLanguage(
      mongooseAdapter({
        url: MONGODB_URI,
        ...(isReadPreferenceSecondary()
          ? {
              connectOptions: {
                autoIndex:
                  EnvUtils.GetAsBoolean(Env.MONGOOSE_ENABLE_AUTO_INDEX) ||
                  false,
                autoCreate: false,
              },
            }
          : {}),
      }),
    ),
  ),
};

const config = {
  i18n: {
    resources: {
      en: {
        general: {
          "export-list-csv": "Export list (CSV)",
          "export-list-json": "Export list (JSON)",
        },
      },
      it: {
        general: {
          "export-list-csv": "Esporta lista (CSV)",
          "export-list-json": "Esporta lista (JSON)",
        },
      },
    },
  },
  serverURL: PAYLOAD_PUBLIC_SERVER_URL,
  endpoints: [
    // Used only by the admin UI: /api/admin/*
    ...(ServeModes.ServesAdmin(serveMode)
      ? [...permissionsEndpoints, ...customCollectionsEndpoints]
      : []),
    // Who a socket's credential is; registered only in realtime mode, where no route is exposed
    ...(ServeModes.ServesRealtime(serveMode) ? realtimeIdentityEndpoints : []),
    // Management API (Phase 5): /api/management/v1, backoffice only (RT2)
    ...(ServeModes.ServesManagementApi(serveMode)
      ? [
          ...eventSubscriptionsEndpoints,
          ...deliveriesEndpoints,
          ...auditLogEndpoints,
          ...rolesEndpoints,
          ...instancesEndpoints,
          ...entitiesEndpoints,
          ...openApiEndpoints,
        ]
      : []),
    // MCP server: /api/mcp, off by default. Not in the browser's bundle.
    ...(typeof window === "undefined"
      ? McpEndpoints(serveMode, process.env)
      : []),
  ],
  admin: {
    disable:
      !ServeModes.ServesAdmin(serveMode) ||
      EnvUtils.GetAsBoolean(process.env.PAYLOAD_DISABLE_ADMIN) ||
      false,
    // The browser's bundle has an empty module in its place.
    bundler: typeof window === "undefined" ? AdminBundler() : undefined,
    user: Slugs.Users,
    indexHTML: path.resolve(__dirname, "./index.html"),
    // Backoffice palette (red, blue, black, grey, yellow); loaded after the admin styles.
    css: path.resolve(__dirname, "./admin/theme.scss"),
    meta: {
      titleSuffix: Meta?.TitleSuffix,
      favicon: "/assets/favicon.svg",
      ogImage: "/assets/logo.svg",
    },
    avatar: Avatar,
    components: {
      ...(Env.CAN_HIDE_PRESENTED_BY
        ? {}
        : { beforeNavLinks: [PoweredByMzinga] }),
      beforeDashboard: [RestartPending, AdministerInstance],
      // Reloads once after login when the config was built without custom entities.
      // ConfirmPrivileged asks administrators for a code when Mzinga wants one.
      providers: [ConfigRefresh, ConfirmPrivileged],
      afterNavLinks: [SessionsNavLink, PermissionsNavLink, ApiDocsNavLink],
      views: {
        Permissions: {
          Component: PermissionsView,
          path: "/permissions",
          exact: true,
        },
        // A credential, or `new/<guide>`, follows in the address.
        ConnectSystem: { Component: ConnectSystemView, path: CONNECT_PATH },
        // In the place of core's page: it also asks for the second step.
        Login: { Component: LoginView, path: "/login", exact: true },
        SecondStep: {
          Component: SecondStepView,
          path: SECOND_STEP_PATH,
          exact: true,
        },
        Sessions: {
          Component: SessionsView,
          path: SESSIONS_PATH,
          exact: true,
        },
        // The ID of the request follows.
        ConnectAssistant: {
          Component: ConnectAssistantView,
          path: ASSISTANT_PATH,
        },
      },
      graphics: {
        Icon,
        Logo,
      },
    },
    webpack: (config: any) => {
      return {
        ...config,
        resolve: {
          ...config.resolve,
          fallback: {
            ...config.resolve.fallback,
            tls: false,
            net: false,
            querystring: false,
            os: false,
            path: false,
            child_process: false,
            crypto: false,
            fs: false,
            https: false,
            util: require.resolve("util/"),
            worker_threads: false,
            tty: require.resolve("tty-browserify"),
            stream: require.resolve("stream-browserify"),
          },
          alias: {
            ...config.resolve.alias,
            redis: false,
            "rabbitmq-client": false,
            "node-fetch": false,
            // Describes the REST API from the running server.
            "@mzinga/openapi": false,
            // Server-only storage adapters and their cloud SDKs (see src/storage).
            "@mzinga/plugin-cloud-storage/s3": false,
            "@mzinga/plugin-cloud-storage/azure": false,
            "@mzinga/plugin-cloud-storage/gcs": false,
            "@azure/identity": false,
            // Server only (DBUtils, CustomEntitiesStore). mongoose 9 and the
            // MongoDB 7 driver need Node built-ins webpack can't bundle.
            mongoose: false,
            mongodb: false,
            // Builds and serves the admin UI: server only.
            [path.resolve(__dirname, "admin/AdminBundler")]: false,
            // Reads custom entities from MongoDB: server only. The browser
            // asks GET /api/admin/custom-collections.
            [path.resolve(__dirname, "customizations/ServerCustomCollections")]:
              false,
            // Asks Kestra about runs: server only.
            [path.resolve(__dirname, "pipelines/PipelineRunEndpoints")]: false,
            [path.resolve(__dirname, "pipelines/PipelinePreview")]: false,
            // The MCP server and its SDK: server only.
            [path.resolve(__dirname, "mcp/McpEndpoint")]: false,
            [path.resolve(__dirname, "accounts/AccountExpiry")]: false,
            [path.resolve(__dirname, "sessions/Sessions")]: false,
            [path.resolve(__dirname, "secondStep/SecondStep")]: false,
            [path.resolve(__dirname, "passwords/PasswordRules")]: false,
            [path.resolve(__dirname, "passwords/NewPassword")]: false,
            [path.resolve(__dirname, "passwords/PasswordHistory")]: false,
            [path.resolve(__dirname, "privileged/PrivilegedAccess")]: false,
            [path.resolve(__dirname, "mcp/signin/SignInEndpoints")]: false,
            payload: path.resolve("./node_modules/mzinga"),
          },
        },
      };
    },
  },
  editor: slateEditor({}),
  db: dbConfig.db,
  cookiePrefix: utils.GetCookiePrefix(),
  collections: utils.GetFilteredCollections(),
  rateLimit: {
    // Real-time mode: the HTTP routes are only reached in process (never exposed), one
    // read per change and audience, all from the same address: no limit there.
    max: ServeModes.ServesRealtime(serveMode) ? 0 : 10000,
    window: 10000,
  },
  express: {
    // Reads X-Mzinga-Origin, X-Mzinga-Hops and X-Correlation-Id into
    // req.context; used only by envelope v2 events.
    // Tokens of assistants are taken out before any sign-in sees them.
    preMiddleware: [
      EventContextMiddleware,
      ...(typeof window === "undefined" ? [TakeAssistantToken] : []),
    ],
    // Runs after authentication, before every REST and GraphQL route.
    postMiddleware: [
      APIKeyUtils.RequireEnabledAPIKey,
      ...(typeof window === "undefined"
        ? [RequireLiveAccount, RequireOpenSession, TrackPrivileged]
        : []),
    ],
  },
  upload: {
    // Browsers send file names in UTF-8; without this, "è" becomes "Ã¨".
    defParamCharset: "utf8",
    limits: {
      fileSize: Env.UPLOADS_FILE_SIZE_BYTES || 5000000,
    },
  },
  typescript: {
    outputFile: path.resolve(__dirname, "payload-types.ts"),
  },
  graphQL: {
    ...(typeof window === "undefined"
      ? { mutations: SecondStepMutations as any }
      : {}),
    schemaOutputFile: path.resolve(__dirname, "generated-schema.graphql"),
    disable:
      Env.GRAPHQL_DISABLE || !ServeModes.ServesHttpApi(serveMode) || false,
    disablePlaygroundInProduction:
      EnvUtils.GetAsBoolean(Env.GRAPHQL_DISABLE_PLAYGROUND_IN_PRODUCTION) ||
      true,
  },
  telemetry: false,
  localization: {
    locales: Env.LOCALES ? Env.LOCALES.split(",") : ["en", "it"],
    defaultLocale: Env.DEFAULT_LOCALE ? Env.DEFAULT_LOCALE : "it",
    fallback: true,
  },
} as Config;
if (corsConfigs) {
  config.cors = corsConfigs === "*" ? corsConfigs : corsConfigs.split(",");
}
if (csrfConfigs) {
  config.csrf = csrfConfigs.split(",");
}
const buildConfigAsync = async () => {
  let additionalCollections = [];
  let unavailable: Error | undefined;
  try {
    if (Env.IS_BUILD_PROCESS) {
      additionalCollections = [];
    } else if (typeof window === "undefined") {
      // Server and scripts: straight from the database. The server can't
      // start without its custom entities: fail, so the pod restarts and
      // retries.
      try {
        additionalCollections = await LoadCustomCollections();
      } catch (error) {
        unavailable = new Error(
          `Custom entities couldn't be loaded: ${(error as Error)?.message}`,
        );
      }
    } else {
      // Admin UI: logged-in users only. Before login the config has no custom
      // entities; ConfigRefresh reloads the page once the user has logged in.
      const base =
        Env.PAYLOAD_PUBLIC_CONFIG_SERVER_URL || config.serverURL || "";
      const url = `${base}${config.routes?.api || "/api"}${CUSTOM_COLLECTIONS_PATH}`;
      const response = await fetch(url, { credentials: "include" });
      if (response.status === 401) {
        AdminConfigState.loadedWithoutUser = true;
      } else if (!response.ok) {
        MZingaLogger.Instance?.warn(
          `"${url}" answered ${response.status}: no custom entities loaded`,
        );
      } else {
        const body = await response.json();
        additionalCollections = Array.isArray(body) ? body : [];
      }
    }
    // On the server, plain custom entities are registered at runtime once
    // mzinga is up (CustomEntitiesSync): they can then change without a
    // restart. The admin UI in the browser still gets every definition.
    const startupCollections =
      typeof window === "undefined" &&
      IsLiveRegistrationEnabled(process.env as Record<string, string>)
        ? SplitCustomEntities(additionalCollections).startup
        : additionalCollections;
    utils.FilterValidCollections(config, startupCollections);
  } catch (e) {
    MZingaLogger.Instance?.error(e);
  }
  if (unavailable) {
    throw unavailable;
  }
  CollectionCatalog.SetBuiltIn(collections.map((c) => c.slug));
  CollectionCatalog.SetCustomEntities(
    (additionalCollections || [])
      .filter((c) => c && !c.extends)
      .map((c) => c.slug),
  );
  config.plugins = [
    ...(await utils.GetEnabledPlugins(additionalCollections)),
    // Last: built-in collections, plugins and custom entities are all there.
    (incoming) => ({
      ...incoming,
      collections: (incoming.collections || []).map((c) =>
        PublishByLanguage(c),
      ),
    }),
  ];
  const builtConfig = await buildConfig(config);
  builtConfig.collections = utils
    .FilterInvalidRelationships(builtConfig.collections)
    .filter(Boolean) as SanitizedCollectionConfig[];
  // After buildConfig, so plugin collections and custom entities are included.
  utils.AttachWebHooks(builtConfig.collections);
  // Before every other hook that sees a record that was read.
  LeaveOutRemovedFields(builtConfig.collections);
  utils.HideFromPipelinesAdmins(builtConfig.collections);
  // Only collections with custom.externalIdField get POST /api/<slug>/upsert.
  utils.AttachIngestionEndpoints(builtConfig.collections);
  // Audit log (AO1): administration collections, including custom entity definitions.
  AttachAuditHooks(builtConfig.collections);
  // After it: the code is asked before anything else happens.
  if (typeof window === "undefined") {
    AttachPrivilegedHooks(builtConfig.collections);
  }
  // The same steps for custom entities registered at runtime.
  SetCustomEntityTransforms({
    transform: (current, definition) =>
      utils.AttachIngestionEndpoints([
        PublishByLanguage(utils.TransformCollection(current, definition)),
      ])[0],
    attach: (collection) => {
      utils.AttachWebHooks([collection]);
      LeaveOutRemovedFields([collection]);
      utils.HideFromPipelinesAdmins([collection]);
      AttachAuditHooks([collection]);
    },
  });

  return builtConfig;
};
export default buildConfigAsync();
