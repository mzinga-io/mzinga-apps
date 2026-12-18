// Must stay the first import: other modules read the environment when loaded.
import "./mzingaEnv";
import { initRedis } from "@aengz/payload-redis-cache";
import nodemailerSendgrid from "@newesissrl/nodemailer-sendgrid";
import { OIDCRoutes, readSettings } from "@mzinga/plugin-oidc";
import assert from "assert";
import cookieParser from "cookie-parser";
import dotenv from "dotenv";
import express from "express";
import promBundle from "express-prom-bundle";
import fs from "fs/promises";
import payload from "mzinga";
import type { Collection } from "mzinga/dist/collections/config/types";
import payloadPkg from "mzinga/package.json";
import { PayloadRequest } from "mzinga/types";
import net from "net";
import path from "path";
import vm from "vm";
import { RegisterConfigRoutes } from "./endpoints/configRoutes";
import type { OutboxRelay } from "./events/outbox/OutboxRelay";
import type { TaskScheduler } from "./scheduler/TaskScheduler";
import { StartScheduler } from "./scheduler/StartScheduler";
import { StartOutbox } from "./events/outbox/StartOutbox";
import { StartAudit } from "./audit/StartAudit";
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
import { eventSubscriptionsSync } from "./hooks/WebHooksSync";
import { StartLegacyMigrations } from "./upgrade/StartLegacyMigrations";
import { messageBusService } from "./messageBusService";
import { DBUtils } from "./utils/DBUtils";
import { EnvUtils } from "./utils/EnvUtils";
import { GraphQLUtils } from "./utils/GraphQLUtils";
import { MZingaLogger } from "./utils/MZingaLogger";
import { ProcessUtils } from "./utils/ProcessUtils";
import { AccessRulesRegistry } from "./utils/AccessRulesRegistry";
import { RolesRegistry } from "./utils/RolesRegistry";
DBUtils.fixBooleanType();
const customEntities = SharedCustomEntities();
const customEntitiesSync = IsLiveRegistrationEnabled(process.env)
  ? new CustomEntitiesSync(customEntities, {
      intervalMs: CustomEntitiesSyncInterval(process.env),
      onChange: () => void instanceHeartbeat?.Beat(),
    })
  : null;
// Which definitions this instance serves, for the restart status (LR3).
const instanceHeartbeat = customEntitiesSync
  ? new InstanceHeartbeat(() => customEntitiesSync.ServedDefinitions(), {
      intervalMs: HeartbeatInterval(process.env),
      version: payloadPkg.version,
    })
  : null;
const mongoURLRegex = new RegExp(/mongodb:\/\/([\S]*):(\d*)\//i);
dotenv.config();
ProcessUtils.LogUnhandledRejections(MZingaLogger.Instance);
const app = express();
const metricsMiddleware = promBundle({
  includeMethod: true,
  includePath: true,
  includeStatusCode: true,
  includeUp: true,
  customLabels: {
    tenant: process.env.TENANT || "unknown",
    project_type: "coredatalink",
    version: payloadPkg.version,
  },
  promClient: {
    collectDefaultMetrics: {},
  },
});

app.use(metricsMiddleware);
app.use(
  express.json({
    limit: process.env.JSON_LIMITS_SIZE || "20mb",
  }),
);
app.use(cookieParser());
const sendGridAPIKey = process.env.SENDGRID_API_KEY;
// Redirect root to Admin panel
app.get("/", (_, res) => {
  res.redirect("/admin");
});

app.use(
  "/monaco-editor",
  express.static(path.resolve(__dirname, "../node_modules/monaco-editor")),
);
app.use("/assets", express.static(path.resolve(__dirname, "../assets")));

const envConfigFileName = "env-config.js";
const envConfigPath = path.resolve(__dirname, `./${envConfigFileName}`);
app.use(`/${envConfigFileName}`, express.static(envConfigPath));

RegisterConfigRoutes(app);
let outboxRelay: OutboxRelay | null = null;
let taskScheduler: TaskScheduler | null = null;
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
  app.listen(process.env.PORT || 3000);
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
    express: app,
    loggerOptions: MZingaLogger.LoggerOptions,
    onInit: async () => {
      payload.logger.info(
        `MZinga@v${payloadPkg.version}(tenant=${process.env.TENANT}, env=${
          process.env.ENV
        }) Admin URL: ${payload.getAdminURL()}`,
      );
      try {
        await RolesRegistry.Start(payload, process.env as any);
      } catch (error) {
        MZingaLogger.Instance?.error(`[ROLES] Could not load roles: ${error}`);
      }
      // After the roles: definitions are validated against them.
      try {
        await ImportCustomEntityFiles(payload, customEntities);
      } catch (error) {
        MZingaLogger.Instance?.error(
          `[CUSTOM-ENTITIES] Could not move definition files into the collection: ${error}`,
        );
      }
      // Plain custom entities, registered at runtime (LR1). Before the access
      // rules, which may target them. Never throws.
      await customEntitiesSync?.Start(payload);
      await instanceHeartbeat?.Start(payload);
      // Never throws: if the rules can't be loaded, the pod reports not
      // ready (/probes/ready) until a refresh succeeds.
      await AccessRulesRegistry.Start(payload, process.env as any);
      // M2-1: pending 1.x migrations (admin-webhooks, user API keys,
      // admin-operations), once, before the subscriptions load. Never throws.
      await StartLegacyMigrations(payload);
      // Never throws: TTL index of the audit log.
      await StartAudit(payload);
      try {
        await eventSubscriptionsSync.Start(payload);
      } catch (error) {
        MZingaLogger.Instance?.error(
          `[WEBHOOKS] Could not load webhook subscriptions: ${error}`,
        );
      }
      // Guaranteed delivery for v2 events (and v1 with HOOKS_V1_VIA_OUTBOX).
      try {
        outboxRelay = await StartOutbox(payload, process.env);
      } catch (error) {
        MZingaLogger.Instance?.error(`[OUTBOX] Could not start: ${error}`);
      }
      // Scheduled tasks (ST1), after the subscriptions so the first slots
      // reach them. Off with SCHEDULER_ENABLED=false.
      try {
        taskScheduler = StartScheduler(payload, process.env);
      } catch (error) {
        MZingaLogger.Instance?.error(`[SCHEDULER] Could not start: ${error}`);
      }
    },
  });
  DBUtils.createUpdatedAtDescIndexes(payload);
  GraphQLUtils.generateSchema(payload);
  const oidc = readSettings(process.env);
  if (oidc.enabled && oidc.redirectUri) {
    OIDCRoutes(app);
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
    const collectionWithAuth = Object.values(req.payload.collections).find(
      (c: Collection) => Boolean(c.config.auth),
    );
    if (!collectionWithAuth) {
      res.status(404).send(`No collection with "auth" property found`);
      return;
    }
    try {
      await req.payload.find({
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
  app.get("/probes/ready", (req: PayloadRequest, res) => {
    if (!AccessRulesRegistry.IsReady()) {
      res.status(503).send("Access rules not loaded");
      return;
    }
    if (customEntitiesSync && !customEntitiesSync.IsReady()) {
      res.status(503).send("Custom entities not loaded");
      return;
    }
    const { url } = req.payload.db;
    if (!url) {
      res.sendStatus(500);
      return;
    }
    const values = mongoURLRegex.exec(url);
    if (values.length <= 1) {
      res
        .status(500)
        .send(
          `mongoURL provided not fitting the regex ${mongoURLRegex.source}`,
        );
      return;
    }
    values.shift();
    const [rawHost, port] = values;
    let host = rawHost;
    if (host.indexOf("@") > -1) {
      host = host.split("@")[1];
    }
    const tcpClient = new net.Socket();
    tcpClient.connect(+port, host, () => {
      res.sendStatus(200);
      tcpClient.destroy();
    });
  });

  app.get("/probes/startup", (req: PayloadRequest, res) => {
    if (!(
      req.payload.collections && Object.keys(req.payload.collections).length
    )) {
      res.sendStatus(500);
      return;
    }
    res.sendStatus(200);
  });
};
start().catch(ProcessUtils.ExitOnStartupFailure(MZingaLogger.Instance));
process.on("SIGINT", async function () {
  await taskScheduler?.Stop();
  AccessRulesRegistry.Stop();
  await customEntitiesSync?.Stop();
  await instanceHeartbeat?.Stop();
  await eventSubscriptionsSync.Stop();
  await outboxRelay?.Stop();
  await messageBusService.close();
  process.exit();
});
// Kubernetes stops pods with SIGTERM: leave the instance list first (at most
// two seconds), then terminate as before.
process.once("SIGTERM", async function () {
  await Promise.race([
    Promise.all([instanceHeartbeat?.Stop(), taskScheduler?.Stop()]),
    new Promise((resolve) => setTimeout(resolve, 2000).unref()),
  ]);
  process.kill(process.pid, "SIGTERM");
});
