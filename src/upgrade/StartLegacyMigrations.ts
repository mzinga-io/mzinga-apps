import type { Payload } from "mzinga";
import { ImportAdminOperations } from "../audit/StartAudit";
import {
  MigrateUserApiKeys,
  RawUserKeySource,
} from "../scripts/migrateUserApiKeys";
import { MigrateWebhooks, RawWebhooksSource } from "../scripts/migrateWebhooks";
import { MigrateRolesFromEnvironment } from "../utils/RolesRegistry";
import { LegacyMigration, RunLegacyMigrations } from "./LegacyMigrations";

// server.ts loads this module before Mzinga starts: light imports only (no
// collections or configs, which pull in the admin UI styles).

/**
 * The 1.x migrations apps 1.0 runs at startup (M2-1), in order. The built-in
 * roles are seeded by RolesRegistry.Start, before these.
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
];

export const StartLegacyMigrations = (payload: Payload) =>
  RunLegacyMigrations(payload, LEGACY_MIGRATIONS);
