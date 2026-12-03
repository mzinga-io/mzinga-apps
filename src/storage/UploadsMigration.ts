import fs from "fs/promises";
import { createRequire } from "module";
import type { Payload } from "mzinga";
import type { PayloadRequest } from "mzinga/types";
import path from "path";
import { CloudStorageConfig } from "./CloudStorageConfig";
import { type CloudSettings, CloudStoragePlugin } from "./CloudStoragePlugin";

// Copies files that were uploaded while Mzinga used local storage into the
// configured cloud storage, then sets each document's `prefix` so the cloud
// adapter finds them. Run it once, after switching STORAGE_PROVIDER.

type UploadDoc = {
  id: string | number;
  filename?: string;
  mimeType?: string;
  prefix?: string | null;
  sizes?: Record<
    string,
    { filename?: string | null; mimeType?: string | null }
  >;
};

export type MigrationFailure = { id: string | number; reason: string };

export type CollectionReport = {
  slug: string;
  prefix: string;
  /** Documents without a prefix, i.e. still pointing at local storage. */
  pending: number;
  migrated: number;
  /** Documents with no file attached; nothing to copy, prefix still set. */
  withoutFile: number;
  failed: MigrationFailure[];
};

export type MigrationOptions = {
  payload: Payload;
  settings: CloudSettings;
  dryRun?: boolean;
  /** Restrict to these slugs (must also be cloud storage targets). */
  collections?: string[];
  log?: (message: string) => void;
};

const getFiles = (doc: UploadDoc) => {
  const files = new Map<string, string | undefined>();
  if (doc.filename) files.set(doc.filename, doc.mimeType);
  for (const size of Object.values(doc.sizes || {})) {
    if (size?.filename && !files.has(size.filename)) {
      files.set(size.filename, size.mimeType || doc.mimeType);
    }
  }
  return Array.from(files.entries()).map(([filename, mimeType]) => ({
    filename,
    mimeType,
  }));
};

/** The parts of the Mongo and Postgres adapters used by setPrefix. */
type PrefixWritableDB = Payload["db"] & {
  drizzle?: {
    update: (table: unknown) => {
      set: (values: { prefix: string }) => {
        where: (condition: unknown) => Promise<unknown>;
      };
    };
  };
  tableNameMap?: Map<string, string>;
  tables?: Record<string, { id: unknown; prefix?: unknown }>;
};

/**
 * Sets only the `prefix` column/field, without running collection hooks,
 * so no webhooks or other side effects fire for these documents.
 */
const setPrefix = async (
  payload: Payload,
  slug: string,
  id: string | number,
  prefix: string,
) => {
  const db = payload.db as PrefixWritableDB;
  if (db.name === "postgres") {
    // updateOne() rewrites relationship and locale rows from `data`, so a partial
    // update is not safe there. Update the single text column instead.
    const pgRequire = createRequire(require.resolve("@mzinga/db-postgres"));
    const { eq } = pgRequire("drizzle-orm");
    const toSnakeCase = pgRequire("to-snake-case");
    const table = db.tables?.[db.tableNameMap?.get(toSnakeCase(slug)) ?? ""];
    if (!table?.prefix || !db.drizzle) {
      throw new Error(`table for "${slug}" has no prefix column`);
    }
    await db.drizzle.update(table).set({ prefix }).where(eq(table.id, id));
    return;
  }
  // MongoDB: findOneAndUpdate with a plain object is a partial $set.
  await db.updateOne({
    collection: slug,
    data: { prefix },
    req: {} as PayloadRequest,
    where: { id: { equals: id } },
  });
};

export const UploadsMigration = {
  async Run({
    payload,
    settings,
    dryRun = false,
    collections,
    log = () => undefined,
  }: MigrationOptions): Promise<CollectionReport[]> {
    const { targetSlugs } = CloudStoragePlugin.GetTargetSlugs(
      settings,
      Object.values(payload.collections).map((c) => c.config),
    );
    const unknown = (collections || []).filter((s) => !targetSlugs.includes(s));
    if (unknown.length) {
      throw new Error(
        `Not cloud storage collections: ${unknown.join(", ")}. Targets are: ${targetSlugs.join(", ")}.`,
      );
    }
    const slugs = collections?.length ? collections : targetSlugs;
    const adapter = CloudStoragePlugin.CreateAdapter(settings);
    const reports: CollectionReport[] = [];

    for (const slug of slugs) {
      const collection = payload.collections[slug].config;
      const prefix = CloudStorageConfig.GetCollectionPrefix(
        settings.prefix,
        slug,
      );
      const staticDir = path.resolve(
        payload.config.paths.configDir,
        collection.upload.staticDir,
      );
      const generated = adapter({ collection, prefix });
      const report: CollectionReport = {
        slug,
        prefix,
        pending: 0,
        migrated: 0,
        withoutFile: 0,
        failed: [],
      };
      reports.push(report);

      const { docs } = await payload.find({
        collection: slug,
        depth: 0,
        overrideAccess: true,
        pagination: false,
        showHiddenFields: true,
        where: {
          or: [{ prefix: { exists: false } }, { prefix: { equals: "" } }],
        },
      });
      report.pending = docs.length;
      log(
        `${slug}: ${docs.length} document(s) to migrate from ${staticDir} to "${prefix}/"`,
      );

      for (const doc of docs as unknown as UploadDoc[]) {
        try {
          const files = getFiles(doc);
          if (!files.length) {
            report.withoutFile++;
            if (!dryRun) await setPrefix(payload, slug, doc.id, prefix);
            continue;
          }

          const missing = [];
          for (const { filename } of files) {
            try {
              await fs.access(path.join(staticDir, filename));
            } catch {
              missing.push(filename);
            }
          }
          if (missing.length) {
            throw new Error(`missing local file(s): ${missing.join(", ")}`);
          }

          if (dryRun) {
            report.migrated++;
            continue;
          }

          for (const { filename, mimeType } of files) {
            const buffer = await fs.readFile(path.join(staticDir, filename));
            await generated.handleUpload({
              collection,
              data: { prefix },
              file: {
                buffer,
                filename,
                filesize: buffer.length,
                mimeType: mimeType || "application/octet-stream",
              },
              req: { payload } as unknown as PayloadRequest,
            });
          }
          // Only after every file is in cloud storage: from now on the
          // document is served from there.
          await setPrefix(payload, slug, doc.id, prefix);
          report.migrated++;
        } catch (error) {
          report.failed.push({
            id: doc.id,
            reason: error instanceof Error ? error.message : String(error),
          });
          log(
            `${slug} ${doc.id}: FAILED, ${report.failed[report.failed.length - 1].reason}`,
          );
        }
      }
    }
    return reports;
  },
};
