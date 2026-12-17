/*
 * Copies files uploaded while Mzinga used local storage into the configured
 * cloud storage (STORAGE_PROVIDER and its settings), then points each document
 * at its new location. Safe to re-run: documents that already have a prefix
 * are skipped.
 *
 *   npm run storage:migrate -- --dry-run
 *   npm run storage:migrate -- --collections=files,media
 *
 * In the container image:
 *   PAYLOAD_CONFIG_PATH=dist/mzinga.config.js node dist/scripts/migrateUploadsToCloudStorage.js --dry-run
 *
 * The local upload folders must be readable at the same path the app used
 * (<TENANT>/uploads/<collection>), e.g. by mounting the old volume.
 */
import dotenv from "dotenv";
import payload from "mzinga";
import { CloudStorageConfig } from "../storage/CloudStorageConfig";
import { UploadsMigration } from "../storage/UploadsMigration";
import { DBUtils } from "../utils/DBUtils";
import { MZingaLogger } from "../utils/MZingaLogger";
import { ApplyMzingaEnvAliases } from "../utils/MzingaEnv";

const parseArgs = (argv: string[]) => {
  const dryRun = argv.includes("--dry-run");
  const collectionsArg = argv
    .find((a) => a.startsWith("--collections="))
    ?.slice("--collections=".length);
  const collections = collectionsArg
    ?.split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const unknownArgs = argv.filter(
    (a) => a !== "--dry-run" && !a.startsWith("--collections="),
  );
  if (unknownArgs.length) {
    throw new Error(`Unknown argument(s): ${unknownArgs.join(" ")}`);
  }
  return { dryRun, collections };
};

const main = async () => {
  dotenv.config();
  // As in server.ts: MZINGA_* names (e.g. MZINGA_SECRET) fill PAYLOAD_*.
  ApplyMzingaEnvAliases(process.env);
  const { dryRun, collections } = parseArgs(process.argv.slice(2));

  const settings = CloudStorageConfig.Parse(process.env as never);
  if (settings.provider === "local") {
    throw new Error(
      "STORAGE_PROVIDER is local: set the cloud storage settings first.",
    );
  }

  // mzinga.config.ts reads the custom entities (and their upload
  // collections) from the database.
  DBUtils.fixBooleanType();

  await payload.init({
    local: true,
    loggerOptions: MZingaLogger.LoggerOptions,
    secret: process.env.PAYLOAD_SECRET || "",
  });

  const log = (m: string) => MZingaLogger.Instance?.info(`[STORAGE] ${m}`);
  log(
    `${dryRun ? "Dry run: " : ""}migrating local uploads to ${settings.provider}`,
  );
  const reports = await UploadsMigration.Run({
    payload,
    settings,
    dryRun,
    collections,
    log,
  });

  let failed = 0;
  for (const r of reports) {
    failed += r.failed.length;
    log(
      `${r.slug}: pending ${r.pending}, ${dryRun ? "ready" : "migrated"} ${r.migrated}, without file ${r.withoutFile}, failed ${r.failed.length}`,
    );
    for (const f of r.failed) log(`  ${r.slug} ${f.id}: ${f.reason}`);
  }
  process.exitCode = failed ? 1 : 0;
};

main()
  .catch((error) => {
    MZingaLogger.Instance?.error(
      `[STORAGE] Migration failed: ${error instanceof Error ? error.message : error}`,
    );
    process.exitCode = 1;
  })
  .finally(() => {
    // Payload keeps the database connection open; exit explicitly.
    setTimeout(() => process.exit(process.exitCode ?? 0), 100);
  });
