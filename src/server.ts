// Must stay the first import: other modules read the environment when loaded.
import "./mzingaEnv";
import { initRedis } from "@aengz/payload-redis-cache";
import nodemailerSendgrid from "@newesissrl/nodemailer-sendgrid";
import { OIDCRoutes, readSettings } from "@mzinga/plugin-oidc";
import { register } from "@prometheus-io/client";
import assert from "assert";
import cookieParser from "cookie-parser";
import dotenv from "dotenv";
import express from "express";
import promBundle from "express-prom-bundle";
import fs from "fs/promises";
import http from "http";
import payload from "mzinga";
import type { Collection } from "mzinga/dist/collections/config/types";
import payloadPkg from "mzinga/package.json";
import { PayloadRequest } from "mzinga/types";
import path from "path";
import vm from "vm";
import { RegisterConfigRoutes } from "./endpoints/configRoutes";
import type { OutboxRelay } from "./events/outbox/OutboxRelay";
import type { TaskScheduler } from "./scheduler/TaskScheduler";
import { NameRemovedFieldsAtStartup } from "./removedFields/FindRemovedFields";
import { StartScheduler } from "./scheduler/StartScheduler";
import {
  StartPipelines,
  type PipelinesService,
} from "./pipelines/StartPipelines";
import { ArePipelinesEnabled } from "./pipelines/PipelineModel";
import { HelpRoutes } from "./help/HelpPages";
import { JsonataHelpPage } from "./pipelines/help/JsonataHelpPage";
import { JSONATA_HELP_PATH } from "./pipelines/ui/KestraUiAccess";
import { KESTRA_UI_PATH } from "./pipelines/ui/KestraUiAccess";
import { Outbox } from "./events/outbox/OutboxStore";
import { StartOutbox } from "./events/outbox/StartOutbox";
import { StartAudit } from "./audit/StartAudit";
import { StartPasswords } from "./passwords/StartPasswords";
import {
  CustomEntitiesSync,
  CustomEntitiesSyncInterval,
} from "./customizations/CustomEntitiesSync";
import { ImportCustomEntityFiles } from "./customizations/ImportCustomEntityFiles";
import { IsLiveRegistrationEnabled } from "./customizations/LiveCustomEntities";
import { SharedCustomEntities } from "./customizations/ServerCustomCollections";
import {
  HeartbeatInterval,
  InstanceHeartbeat,
} from "./operations/InstanceHeartbeat";
import {
  MetricsPort,
  RegisterOutboxMetrics,
  ServeMetrics,
} from "./operations/Metrics";
import { eventSubscriptionsSync } from "./hooks/WebHooksSync";
import {
  StartEarlyMigrations,
  StartLegacyMigrations,
} from "./upgrade/StartLegacyMigrations";
import { MonacoLanguageFiles } from "./utils/MonacoLanguageFiles";
import { RunExclusive } from "./upgrade/LegacyMigrations";
import { RegisterSignInMetadata } from "./mcp/signin/SignInMetadata";
import { McpSettings } from "./mcp/McpSettings";
import { messageBusService } from "./messageBusService";
import { DBUtils } from "./utils/DBUtils";
import { DatabaseReady, type PingableDatabase } from "./utils/DatabaseReady";
import { EnvUtils } from "./utils/EnvUtils";
import { GraphQLUtils } from "./utils/GraphQLUtils";
import { MZingaLogger } from "./utils/MZingaLogger";
import { Shutdown } from "./utils/Shutdown";
import { ProcessUtils } from "./utils/ProcessUtils";
import { AccessRulesRegistry } from "./utils/AccessRulesRegistry";
import { RolesRegistry } from "./utils/RolesRegistry";
import { ServeModes } from "./utils/ServeMode";
import { TrustProxy } from "./utils/TrustProxy";
import { RealtimeSettings } from "./realtime/RealtimeOptions";
import { StartRealtime, type RealtimeService } from "./realtime/StartRealtime";
// What this process serves (RT2): backoffice (default), api or realtime.
const serveMode = ServeModes.Get();
const realtimeMode = ServeModes.ServesRealtime(serveMode);
DBUtils.fixBooleanType();
const customEntities = SharedCustomEntities();
const customEntitiesSync = IsLiveRegistrationEnabled(process.env)
  ? new CustomEntitiesSync(customEntities, {
      intervalMs: CustomEntitiesSyncInterval(process.env),
      onChange: () => void instanceHeartbeat?.Beat(),
    })
  : null;
// Which definitions this instance serves, for the restart status (LR3). Real-time
// processes aren't restarted by the rolling restart, so they don't report.
const instanceHeartbeat =
  customEntitiesSync && !realtimeMode
    ? new InstanceHeartbeat(() => customEntitiesSync.ServedDefinitions(), {
        intervalMs: HeartbeatInterval(process.env),
        version: payloadPkg.version,
      })
    : null;
dotenv.config();
ProcessUtils.LogUnhandledRejections(MZingaLogger.Instance);
// The public HTTP server. In realtime mode Mzinga's routes go on `privateApp`, which never
// listens: they are reached in process only (StartRealtime), and the public port serves
// only WebSockets, probes and metrics.
const app = express();
const privateApp = realtimeMode ? express() : app;
// Behind an ingress the client address is in X-Forwarded-For: without this every client
// shares the ingress address, and its rate limit.
app.set("trust proxy", TrustProxy.Hops());
const metricLabels = {
  tenant: process.env.TENANT || "unknown",
  project_type: "coredatalink",
  version: payloadPkg.version,
};
const metricsPort = MetricsPort(process.env);
const metricsApp = metricsPort ? express() : null;
const metricsMiddleware = promBundle({
  // With METRICS_PORT, /metrics is on that port only.
  autoregister: !metricsApp,
  metricsApp,
  includeMethod: true,
  includePath: true,
  includeStatusCode: true,
  includeUp: true,
  customLabels: metricLabels,
  // Kestra's addresses have the ID of a run: one label for all of them.
  normalizePath: (req, options) =>
    req.originalUrl.startsWith(`${KESTRA_UI_PATH}/`)
      ? KESTRA_UI_PATH
      : promBundle.normalizePath(req, options),
  promClient: {
    collectDefaultMetrics: {},
  },
});

app.use(metricsMiddleware);
if (metricsApp) {
  // Not on the public port: it may be reachable from outside.
  RegisterOutboxMetrics(register, () => Outbox.store, metricLabels);
  ServeMetrics(metricsApp, metricsPort);
}
// Kestra's pages for the pipelines. Before the body parsers: requests are passed on.
let kestraUi: express.RequestHandler | null = null;
if (ServeModes.ServesAdmin(serveMode)) {
  app.use(KESTRA_UI_PATH, (req, res, next) =>
    kestraUi ? kestraUi(req, res, next) : res.sendStatus(404),
  );
}
privateApp.use(
  express.json({
    limit: process.env.JSON_LIMITS_SIZE || "20mb",
  }),
);
privateApp.use(cookieParser());
const sendGridAPIKey = process.env.SENDGRID_API_KEY;
const envConfigFileName = "env-config.js";
const envConfigPath = path.resolve(__dirname, `./${envConfigFileName}`);
if (ServeModes.ServesAdmin(serveMode)) {
  // Redirect root to Admin panel
  app.get("/", (_, res) => {
    res.redirect("/admin");
  });
  const monacoDir = path.resolve(__dirname, "../node_modules/monaco-editor");
  app.use("/monaco-editor", MonacoLanguageFiles(monacoDir));
  app.use("/monaco-editor", express.static(monacoDir));
  HelpRoutes().forEach(([path, handler]) => app.get(path, handler));
  app.get(JSONATA_HELP_PATH, JsonataHelpPage());
  if (McpSettings.IsOn(serveMode, process.env)) {
    RegisterSignInMetadata(app, () => payload.config);
  }
  app.use(
    `/${envConfigFileName}`,
    express.static(envConfigPath, {
      cacheControl: false,
      setHeaders: (res) => res.setHeader("Cache-Control", "no-store"),
    }),
  );
}
if (ServeModes.ServesHttpApi(serveMode)) {
  app.use("/assets", express.static(path.resolve(__dirname, "../assets")));
  RegisterConfigRoutes(app);
}
// Probes answer from the start, also while the migrations run (they may take
// minutes and wait for other pods): /probes/startup and the health probes
// pass once Mzinga has its collections; /probes/ready waits for the end of the
// startup.
let startupComplete = false;
const RegisterProbes = () => {
  if (realtimeMode) {
    // The old WebSocket service's liveness probe.
    app.get("/probes/health", (_, res) => {
      res.sendStatus(200);
    });
  }
  app.get("/probes/backoffice/health", async (_, res) => {
    if (!(await fs.stat(envConfigPath))) {
      res.status(404).send(`${envConfigFileName} not found`);
      return;
    }
    const envConfigContent = await fs.readFile(envConfigPath, {
      encoding: "utf8",
    });
    try {
      const script = new vm.Script(envConfigContent);
      const ctx = vm.createContext({ window: {} });
      script.runInContext(ctx);
      assert.equal(
        ctx.window._env_ != null,
        true,
        `The file "${envConfigFileName}" doesn't contain the mandatory "_env_" property`,
      );
    } catch (e) {
      res.status(500).send({ msg: e.message, content: envConfigContent });
      return;
    }
    res.status(200).send(`Valid "${envConfigFileName}" file found`);
  });
  app.get("/probes/api/health", async (req: PayloadRequest, res) => {
    const collectionWithAuth = Object.values(payload.collections).find(
      (c: Collection) => Boolean(c.config.auth),
    );
    if (!collectionWithAuth) {
      res.status(404).send(`No collection with "auth" property found`);
      return;
    }
    try {
      await payload.find({
        collection: (collectionWithAuth as any).config.slug,
        limit: 1,
        select: { _id: 1 },
      });
    } catch {
      res
        .status(500)
        .send(`Cannot find "${(collectionWithAuth as any).config.slug}"`);
      return;
    }
    res.sendStatus(200);
  });
  app.get("/probes/ready", async (_, res) => {
    if (!startupComplete) {
      // Migrations and the first loads run before the pod takes traffic.
      res.status(503).send("Starting");
      return;
    }
    if (realtime && !realtime.feed.IsOpen()) {
      res.status(503).send("Change stream not open");
      return;
    }
    if (!AccessRulesRegistry.IsReady()) {
      res.status(503).send("Access rules not loaded");
      return;
    }
    if (customEntitiesSync && !customEntitiesSync.IsReady()) {
      res.status(503).send("Custom entities not loaded");
      return;
    }
    if (!(await DatabaseReady(payload.db as unknown as PingableDatabase))) {
      res.status(503).send("Database not reachable");
      return;
    }
    res.sendStatus(200);
  });

  app.get("/probes/startup", (req: PayloadRequest, res) => {
    if (!(payload.collections && Object.keys(payload.collections).length)) {
      res.sendStatus(500);
      return;
    }
    res.sendStatus(200);
  });
};
RegisterProbes();
let outboxRelay: OutboxRelay | null = null;
let taskScheduler: TaskScheduler | null = null;
let pipelines: PipelinesService | null = null;
let realtime: RealtimeService | null = null;
const start = async () => {
  if (process.env.RABBITMQ_URL) {
    // Try connecting to RabbitMQ if env is set
    try {
      await messageBusService.connect(process.env.RABBITMQ_URL);
    } catch (error) {
      MZingaLogger.Instance?.error(
        { err: error },
        "Failed to connect to RabbitMQ",
      );
    }
  }

  if (
    process.env.REDIS_URI &&
    EnvUtils.GetAsBoolean(process.env.PAYLOAD_PUBLIC_ENABLE_CACHE_PLUGIN)
  ) {
    initRedis({
      redisUrl: process.env.REDIS_URI,
      redisNamespace: process.env.TENANT,
      redisIndexesName: `${process.env.TENANT}-cache-index`,
    });
  }
  const server = http.createServer(app);
  server.listen(process.env.PORT || 3000);
  await payload.init({
    ...(sendGridAPIKey
      ? {
          email: {
            transportOptions: nodemailerSendgrid({
              apiKey: sendGridAPIKey,
            }),
            fromAddress: process.env.EMAIL_FROM_ADDRESS || "admin@mzinga.io",
            fromName: process.env.EMAIL_FROM_NAME || "Mzinga.io",
          },
        }
      : {}),
    secret: process.env.PAYLOAD_SECRET || "",
    express: privateApp,
    loggerOptions: MZingaLogger.LoggerOptions,
    onInit: async () => {
      payload.logger.info(
        `MZinga@v${payloadPkg.version}(tenant=${process.env.TENANT}, env=${
          process.env.ENV
        }, mode=${serveMode})${
          ServeModes.ServesAdmin(serveMode)
            ? ` Admin URL: ${payload.getAdminURL()}`
            : ""
        }`,
      );
      if (!realtimeMode) {
        // First: every change writes to the audit log, and fails while its
        // indexes are being created. Never throws.
        await StartAudit(payload);
        await StartPasswords(payload);
      }
      try {
        await RolesRegistry.Start(payload, process.env as any);
      } catch (error) {
        MZingaLogger.Instance?.error(`[ROLES] Could not load roles: ${error}`);
      }
      // After the roles: definitions are validated against them. Writes once, so
      // the api and backoffice processes do it, not the real-time ones.
      if (!realtimeMode) {
        // M2-1: the roles from the 0.x environment first, since definition
        // files may use them. Waits if another instance is running it.
        await StartEarlyMigrations(payload);
        try {
          // One instance at a time, so pods starting together don't import
          // the same file twice.
          await RunExclusive(payload, "custom-entity-files", () =>
            ImportCustomEntityFiles(payload, customEntities),
          );
        } catch (error) {
          MZingaLogger.Instance?.error(
            `[CUSTOM-ENTITIES] Could not move definition files into the collection: ${error}`,
          );
        }
      }
      // Plain custom entities, registered at runtime (LR1). Before the access
      // rules, which may target them. Never throws.
      await customEntitiesSync?.Start(payload);
      await instanceHeartbeat?.Start(payload);
      // Never throws: if the rules can't be loaded, the pod reports not
      // ready (/probes/ready) until a refresh succeeds.
      await AccessRulesRegistry.Start(payload, process.env as any);
      if (!realtimeMode) {
        // M2-1: pending 0.x migrations (admin-webhooks, user API keys,
        // admin-operations), once, before the subscriptions load. Waits for
        // the ones another instance is running. Never throws.
        await StartLegacyMigrations(payload);
      }
      try {
        await eventSubscriptionsSync.Start(payload);
      } catch (error) {
        MZingaLogger.Instance?.error(
          `[WEBHOOKS] Could not load webhook subscriptions: ${error}`,
        );
      }
      // Before the outbox, whose relay starts their runs.
      try {
        pipelines = await StartPipelines(payload, process.env, {
          sync: !realtimeMode,
        });
      } catch (error) {
        MZingaLogger.Instance?.error(`[PIPELINES] Could not start: ${error}`);
      }
      // Guaranteed delivery for v2 events (and v1 with HOOKS_V1_VIA_OUTBOX).
      // Real-time processes write too (API client last use, OIDC user sync), so
      // they need the outbox store, but the api and backoffice processes deliver.
      try {
        outboxRelay = await StartOutbox(
          payload,
          realtimeMode
            ? { ...process.env, OUTBOX_RELAY_ENABLED: "false" }
            : process.env,
        );
      } catch (error) {
        MZingaLogger.Instance?.error(`[OUTBOX] Could not start: ${error}`);
      }
      // Scheduled tasks (ST1), after the subscriptions so the first slots
      // reach them. Off with SCHEDULER_ENABLED=false.
      if (!realtimeMode) {
        try {
          taskScheduler = StartScheduler(payload, process.env);
        } catch (error) {
          MZingaLogger.Instance?.error(`[SCHEDULER] Could not start: ${error}`);
        }
      }
    },
  });
  if (!realtimeMode) {
    // In the background: names the fields that the API leaves out. Never throws.
    void NameRemovedFieldsAtStartup(payload);
    DBUtils.createUpdatedAtDescIndexes(payload);
    GraphQLUtils.generateSchema(payload);
  }
  const oidc = readSettings(process.env);
  if (oidc.enabled && oidc.redirectUri && !realtimeMode) {
    OIDCRoutes(app);
  }
  if (ServeModes.ServesAdmin(serveMode)) {
    // Loaded here, not at the top: it needs the collections, which can only be
    // loaded once core has read the configuration (it takes care of the styles).
    const { RegisterApiDocs } = await import("./apiDocs/ApiDocs");
    RegisterApiDocs(app, payload);
    if (ArePipelinesEnabled(process.env)) {
      // Not at the top: it reads the collections, which need Mzinga's configuration.
      const { KestraServerFromEnv, KestraUiProxy } =
        await import("./pipelines/ui/KestraUiProxy");
      const kestra = KestraServerFromEnv(process.env);
      kestraUi = kestra && KestraUiProxy(payload, kestra);
    }
  }
  if (realtimeMode) {
    realtime = StartRealtime({
      payload,
      privateApp,
      server,
      options: RealtimeSettings.Parse(process.env),
      log: {
        info: (msg) => MZingaLogger.Instance?.info(msg),
        warn: (msg) => MZingaLogger.Instance?.warn(msg),
        error: (msg) => MZingaLogger.Instance?.error(msg),
      },
    });
  }
  startupComplete = true;
  MZingaLogger.Instance?.info("Startup complete: ready for traffic");
};
start().catch(ProcessUtils.ExitOnStartupFailure(MZingaLogger.Instance));
process.on("SIGINT", async function () {
  await realtime?.Stop();
  await taskScheduler?.Stop();
  AccessRulesRegistry.Stop();
  await customEntitiesSync?.Stop();
  await instanceHeartbeat?.Stop();
  await eventSubscriptionsSync.Stop();
  await pipelines?.Stop();
  await outboxRelay?.Stop();
  await messageBusService.close();
  process.exit();
});
// Kubernetes stops pods with SIGTERM: hand over to the other pods first.
Shutdown.Add(() =>
  Promise.allSettled([
    instanceHeartbeat?.Stop(),
    taskScheduler?.Stop(),
    realtime?.Stop(),
    pipelines?.Stop(),
  ]),
);
