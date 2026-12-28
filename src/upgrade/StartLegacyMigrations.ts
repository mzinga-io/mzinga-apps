import type { Payload } from "mzinga";
import { ImportAdminOperations } from "../audit/StartAudit";
import {
  MigrateUserApiKeys,
  RawUserKeySource,
} from "../scripts/migrateUserApiKeys";
import { MigrateWebhooks, RawWebhooksSource } from "../scripts/migrateWebhooks";
import {
  MigrateRolesFromEnvironment,
  RolesRegistry,
} from "../utils/RolesRegistry";
import { MZingaLogger } from "../utils/MZingaLogger";
import { MigrateStoryBodies } from "./SharedStoryBody";
import { LegacyMigration, RunLegacyMigrations } from "./LegacyMigrations";

// server.ts loads this module before Mzinga starts: light imports only (no
// collections or configs, which pull in the admin UI styles).

/**
 * The migrations apps runs at startup (M2-1), in order. The built-in
 * roles are seeded by RolesRegistry.Start, before these. The first one runs
 * before the custom entity file import (definitions may use the migrated
 * roles); the others after the access rules are loaded.
 */
export const LEGACY_MIGRATIONS: LegacyMigration[] = [
  {
    // First: the other steps and the access checks need the roles.
    name: "roles-from-environment",
    run: (payload) => MigrateRolesFromEnvironment(payload, process.env),
  },
  {
    // Before the event-subscriptions sync starts, so the migrated
    // subscriptions are live from the first request.
    name: "admin-webhooks-to-event-subscriptions",
    run: async (payload) => {
      const plan = await MigrateWebhooks(payload, {
        apply: true,
        source: RawWebhooksSource(payload),
      });
      const created = plan.filter((p) => p.status === "create").length;
      const failed = plan.filter((p) => p.status === "failed");
      for (const f of failed) {
        payload.logger.warn(
          `[MIGRATIONS] admin-webhooks "${f.key}" (${f.collection} -> ${f.target}) was not migrated: ${f.error}. Its rows stay in admin-webhooks; fix the target or the URL rules and run "node dist/scripts/migrateWebhooks.js --apply" in the API container.`,
        );
      }
      return `${created} subscription(s) created, ${plan.length - created - failed.length} already there, ${failed.length} not migrated; migrated rows are disabled in admin-webhooks`;
    },
  },
  {
    name: "user-api-keys-to-api-clients",
    run: async (payload) => {
      // The users keep their key (it works again only if user API keys are
      // turned back on); each gets an API client with the same key.
      const plan = await MigrateUserApiKeys(payload, {
        apply: true,
        disableUserKeys: false,
        source: RawUserKeySource(payload),
      });
      const created = plan.filter((p) => p.status === "create").length;
      return `${created} API client(s) created with the users' keys, ${plan.length - created} already there`;
    },
  },
  {
    name: "admin-operations-to-audit-log",
    run: async (payload) =>
      `${await ImportAdminOperations(payload)} record(s) copied into the audit log`,
  },
  {
    // 2.5
    name: "stories-shared-body",
    run: (payload) => MigrateStoryBodies(payload),
  },
];

/** Run before the custom entity file import: the roles. */
export const EARLY_MIGRATIONS = ["roles-from-environment"];

const byPhase = (early: boolean) =>
  LEGACY_MIGRATIONS.filter((m) => EARLY_MIGRATIONS.includes(m.name) === early);

/** The roles migration; then reloads the roles another instance may have created. */
export const StartEarlyMigrations = async (payload: Payload) => {
  const outcome = await RunLegacyMigrations(payload, byPhase(true));
  await RolesRegistry.Refresh(payload).catch((error) =>
    MZingaLogger.Instance?.warn(
      `[MIGRATIONS] Could not reload the roles: ${(error as Error)?.message}`,
    ),
  );
  return outcome;
};

/** The other migrations, after the access rules are loaded. */
export const StartLegacyMigrations = (payload: Payload) =>
  RunLegacyMigrations(payload, byPhase(false));

/** Every migration in order (the chart's migration Job). */
export const RunAllLegacyMigrations = async (payload: Payload) => ({
  ...(await StartEarlyMigrations(payload)),
  ...(await StartLegacyMigrations(payload)),
});
