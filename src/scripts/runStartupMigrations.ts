/**
 * Runs the 0.x upgrade migrations (M2-1) and exits: the Helm chart's
 * migration Job runs it before the pods are updated, so the new pods find the
 * data migrated. The pods run the same migrations at start (each once, under a
 * claim), so running this is never required, and running it twice is safe.
 *
 *   node dist/scripts/runStartupMigrations.js     (in the api image)
 *   npm run migrations:run                         (from the sources)
 *
 * Exit code 0 when every migration is done (here or before), 1 when one
 * failed. Without database settings (the chart's first install, before its
 * Secrets exist) there is nothing to migrate: exits 0.
 */
// Must stay the first import: other modules read the environment when loaded.
import "../mzingaEnv";
import payload from "mzinga";
import { MongoMigrationClaims } from "../upgrade/LegacyMigrations";
import {
  LEGACY_MIGRATIONS,
  RunAllLegacyMigrations,
} from "../upgrade/StartLegacyMigrations";
import { MZingaLogger } from "../utils/MZingaLogger";
import { RolesRegistry } from "../utils/RolesRegistry";

/** True when MONGODB_URI is set and has no unresolved `$(VAR)` reference. */
export const HasDatabaseSettings = (uri: string | undefined) =>
  Boolean(uri && uri.trim()) && !/\$\([A-Za-z_][A-Za-z0-9_]*\)/.test(uri!);

const main = async (): Promise<number> => {
  const log = MZingaLogger.Instance;
  if (!HasDatabaseSettings(process.env.MONGODB_URI)) {
    log?.info(
      "[MIGRATIONS] No database settings yet (first install): nothing to migrate",
    );
    return 0;
  }
  await payload.init({
    local: true,
    loggerOptions: MZingaLogger.LoggerOptions,
    secret: process.env.PAYLOAD_SECRET || "",
  });
  // The built-in roles first, as at a pod's start.
  await RolesRegistry.Start(payload, process.env as any);
  const outcome = await RunAllLegacyMigrations(payload);
  // "skipped" is also "done by another instance": check the records.
  const claims = MongoMigrationClaims(payload);
  const failed: string[] = [];
  for (const { name } of LEGACY_MIGRATIONS) {
    const state = await claims.Status!(name);
    if (state?.status !== "done") {
      failed.push(
        `${name} (${outcome[name] ?? "not run"}, ${state?.status ?? "no record"})`,
      );
    }
  }
  if (failed.length) {
    log?.error(
      `[MIGRATIONS] Not done: ${failed.join(", ")}. The pods retry them at start; see the apps-migrations collection for the error.`,
    );
    return 1;
  }
  log?.info("[MIGRATIONS] All migrations are done");
  return 0;
};

if (require.main === module) {
  main()
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error) => {
      MZingaLogger.Instance?.error(
        `[MIGRATIONS] ${(error as Error)?.stack || error}`,
      );
      process.exitCode = 1;
    })
    .finally(() => {
      setTimeout(() => process.exit(process.exitCode ?? 0), 100);
    });
}
