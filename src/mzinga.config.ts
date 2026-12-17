import { loader } from "@monaco-editor/react";
import { webpackBundler } from "@mzinga/bundler-webpack";
import { mongooseAdapter } from "@mzinga/db-mongodb";
import { slateEditor } from "@mzinga/richtext-slate";
import payload from "mzinga";
import { buildConfig, Config } from "mzinga/config";
import type { SanitizedCollectionConfig } from "mzinga/types";
import { collections } from "./collections";
import { Slugs } from "./collections/Slugs";
import AdministerInstance from "./components/AdministerInstance";
import ConfigRefresh from "./components/ConfigRefresh";
import RestartPending from "./components/RestartPending";
import Avatar from "./components/Avatar";
import PoweredByMzinga from "./components/PoweredByMzinga";
import UnauthorizedUploadField from "./components/fields/UnauthorizedUploadField";
import Icon from "./components/graphics/Icon";
import Logo from "./components/graphics/Logo";
import PermissionsNavLink from "./components/views/PermissionsNavLink";
import PermissionsView from "./components/views/PermissionsView";
import { ConfigLoader } from "./configs/ConfigLoader";
import { permissionsEndpoints } from "./endpoints/permissionsEndpoints";
import { deliveriesEndpoints } from "./management/deliveriesEndpoints";
import { eventSubscriptionsEndpoints } from "./management/eventSubscriptionsEndpoints";
import { openApiEndpoints } from "./management/openapi";
import { EventContextMiddleware } from "./events/EventContext";
import { APIKeyUtils } from "./utils/APIKeyUtils";
import { CollectionCatalog } from "./utils/CollectionCatalog";
import { ConfigUtils } from "./utils/ConfigUtils";
import { EnvUtils } from "./utils/EnvUtils";
import { MZingaLogger } from "./utils/MZingaLogger";
import { AttachAuditHooks } from "./audit/AuditHooks";
import { AdminConfigState } from "./customizations/AdminConfigState";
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
import { RecordAudit } from "./audit/AuditLog";
import { auditLogEndpoints } from "./management/auditLogEndpoints";
import { rolesEndpoints } from "./management/rolesEndpoints";
import {
  instancesEndpoints,
  RequestRestart,
  SendRestartOutcome,
} from "./management/instancesEndpoints";
// Kept as require: this file is also bundled in the admin UI, where "path" is replaced.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const path = require("path");
const { Env, Meta } = new ConfigLoader().Load();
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
  db: mongooseAdapter({
    url: MONGODB_URI,
    ...(isReadPreferenceSecondary()
      ? {
          connectOptions: {
            autoIndex:
              EnvUtils.GetAsBoolean(Env.MONGOOSE_ENABLE_AUTO_INDEX) || false,
            autoCreate: false,
          },
        }
      : {}),
  }),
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
    {
      path: "/admin/restart-instance",
      method: "post",
      // Dashboard button. Rolling restart of the tenant's Deployments when
      // the chart allows it (AO2); otherwise, as before, this pod exits.
      // Removed in 2.0 in favour of POST /api/management/v1/instances/restart.
      handler: async (req, res) => {
        const { user } = req;
        if (!user) {
          MZingaLogger.Instance?.debug("No req.user found. Skipping");
          res.status(401).json({ errors: [{ message: "Unauthorized" }] });
          return;
        }
        if (!user.roles?.includes("admin") || user.collection !== Slugs.Users) {
          MZingaLogger.Instance?.debug(
            `User ${user.id} not an admin. Skipping`,
          );
          res.status(401).json({ errors: [{ message: "Unauthorized" }] });
          return;
        }
        const outcome = await RequestRestart(req, "restart-instance");
        if (outcome.supported) {
          SendRestartOutcome(res, outcome);
          return;
        }
        await RecordAudit(
          payload,
          { action: "restart-instance", details: { mode: "process-exit" } },
          { user: user as any, context: req.context },
        );
        MZingaLogger.Instance?.info(
          `Restarting instance. Requested by user: ${user.id}`,
        );
        res.status(202).json({ mode: "process-exit" });
        setTimeout(() => process.exit(1), 500);
      },
    },
    ...permissionsEndpoints,
    ...customCollectionsEndpoints,
    // Management API (Phase 5): /api/management/v1
    ...eventSubscriptionsEndpoints,
    ...deliveriesEndpoints,
    ...auditLogEndpoints,
    ...rolesEndpoints,
    ...instancesEndpoints,
    ...openApiEndpoints,
  ],
  admin: {
    disable: EnvUtils.GetAsBoolean(process.env.PAYLOAD_DISABLE_ADMIN) || false,
    bundler: webpackBundler(),
    user: Slugs.Users,
    indexHTML: path.resolve(__dirname, "./index.html"),
    meta: {
      titleSuffix: Meta?.TitleSuffix,
      favicon: "/assets/favicon.ico",
      ogImage: "/assets/logo.svg",
    },
    avatar: Avatar,
    components: {
      ...(Env.CAN_HIDE_PRESENTED_BY
        ? {}
        : { beforeNavLinks: [PoweredByMzinga] }),
      beforeDashboard: [RestartPending, AdministerInstance],
      // Reloads once after login when the config was built without custom entities.
      providers: [ConfigRefresh],
      afterNavLinks: [PermissionsNavLink],
      views: {
        Permissions: {
          Component: PermissionsView,
          path: "/permissions",
          exact: true,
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
            // Server-only storage adapters and their cloud SDKs (see src/storage).
            "@mzinga/plugin-cloud-storage/s3": false,
            "@mzinga/plugin-cloud-storage/azure": false,
            "@mzinga/plugin-cloud-storage/gcs": false,
            "@azure/identity": false,
            // Reads custom entities from MongoDB: server only. The browser
            // asks GET /api/admin/custom-collections.
            [path.resolve(__dirname, "customizations/ServerCustomCollections")]:
              false,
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
    max: 10000,
    window: 10000,
  },
  express: {
    // Reads X-Mzinga-Origin, X-Mzinga-Hops and X-Correlation-Id into
    // req.context; used only by envelope v2 events.
    preMiddleware: [EventContextMiddleware],
    // Runs after authentication, before every REST and GraphQL route.
    postMiddleware: [APIKeyUtils.RequireEnabledAPIKey],
  },
  upload: {
    limits: {
      fileSize: Env.UPLOADS_FILE_SIZE_BYTES || 5000000,
    },
  },
  typescript: {
    outputFile: path.resolve(__dirname, "payload-types.ts"),
  },
  graphQL: {
    schemaOutputFile: path.resolve(__dirname, "generated-schema.graphql"),
    disable: Env.GRAPHQL_DISABLE || false,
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
      const base = Env.PAYLOAD_PUBLIC_CONFIG_SERVER_URL || config.serverURL || "";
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
  utils.AddWebHooksCollectionOptions(config);
  utils.AddAccessRulesCollectionOptions(config);
  config.plugins = await utils.GetEnabledPlugins(additionalCollections);
  const builtConfig = await buildConfig(config);
  builtConfig.collections = utils
    .FilterInvalidRelationships(builtConfig.collections)
    .filter(Boolean) as SanitizedCollectionConfig[];
  // After buildConfig, so plugin collections and custom entities are included.
  utils.AttachWebHooks(builtConfig.collections);
  // Only collections with custom.externalIdField get POST /api/<slug>/upsert.
  utils.AttachIngestionEndpoints(builtConfig.collections);
  // Audit log (AO1): administration collections, including custom entity definitions.
  AttachAuditHooks(builtConfig.collections);
  // The same steps for custom entities registered at runtime.
  SetCustomEntityTransforms({
    transform: (current, definition) =>
      utils.AttachIngestionEndpoints([
        utils.TransformCollection(current, definition),
      ])[0],
    attach: (collection) => {
      utils.AttachWebHooks([collection]);
      AttachAuditHooks([collection]);
    },
  });

  return builtConfig;
};
export default buildConfigAsync();
