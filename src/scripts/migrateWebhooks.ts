/*
 * Moves backoffice webhooks (admin-webhooks) to event subscriptions
 * (decision ES1). Rows of one admin-webhooks document with the same target,
 * envelope version and field become one subscription with several events.
 * Migrated rows are disabled, not deleted, so the change can be undone by
 * re-enabling them. Safe to re-run: disabled rows are skipped. Mzinga apps
 * 1.0 runs it at startup (M2-1); the script stays for a dry run.
 *
 *   npm run webhooks:migrate              # dry run: lists what would change
 *   npm run webhooks:migrate -- --apply   # creates the subscriptions, disables the rows
 *
 * In the container image:
 *   PAYLOAD_CONFIG_PATH=dist/mzinga.config.js node dist/scripts/migrateWebhooks.js
 */
import dotenv from "dotenv";
import payload from "mzinga";
import {
  EVENT_SUBSCRIPTIONS_SLUG,
  SafeUrl,
  SlugifyKey,
} from "../events/subscriptions/SubscriptionModel";
import { MZingaLogger } from "../utils/MZingaLogger";
import { ApplyMzingaEnvAliases } from "../utils/MzingaEnv";

const ARGS = ["--apply"];
const WEBHOOKS_SLUG = "admin-webhooks";

type Row = {
  id?: string;
  event?: string;
  type?: string;
  url?: string;
  envelopeVersion?: string | number;
  fieldReference?: string;
  disabled?: boolean;
};

type WebhooksDoc = {
  id: string;
  friendlyName?: string;
  collectionReference?: string;
  webhooks?: Row[];
};

export type WebhookMigration = {
  webhooksId: string;
  key: string;
  collection: string;
  field: string | null;
  events: string[];
  target: string;
  envelopeVersion: "1" | "2";
  rows: number;
  /** "failed": the subscription was rejected (e.g. by the URL rules); its rows stay enabled. */
  status: "create" | "exists" | "failed";
  error?: string;
};

const groupKey = (row: Row) =>
  [
    row.type === "rabbitmq" ? "rabbitmq" : `http:${row.url || ""}`,
    String(row.envelopeVersion ?? "1") === "2" ? "2" : "1",
    row.fieldReference || "",
  ].join("|");

/** Where the admin-webhooks documents are read and their rows disabled. */
export type WebhooksSource = {
  find: () => Promise<WebhooksDoc[]>;
  disableRows: (id: string, webhooks: Row[]) => Promise<void>;
};

/** Through the admin-webhooks collection (Mzinga apps 0.x). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const PayloadWebhooksSource = (mz: any): WebhooksSource => ({
  find: async () =>
    ((
      await mz.find({
        collection: WEBHOOKS_SLUG,
        depth: 0,
        overrideAccess: true,
        pagination: false,
      })
    )?.docs || []) as WebhooksDoc[],
  disableRows: async (id, webhooks) => {
    await mz.update({
      collection: WEBHOOKS_SLUG,
      id,
      data: { webhooks },
      overrideAccess: true,
    });
  },
});

/**
 * Straight from MongoDB: apps 1.0 has no admin-webhooks collection any more,
 * but a tenant's documents stay until they're migrated (M2-1).
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const RawWebhooksSource = (mz: any): WebhooksSource => {
  const collection = () => mz.db.connection.db.collection(WEBHOOKS_SLUG);
  // Stored ids (ObjectId or string) by their string form, from find().
  const ids = new Map<string, unknown>();
  return {
    find: async () =>
      (await collection().find({}).toArray()).map(
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        ({ _id, ...doc }: any) => {
          ids.set(String(_id), _id);
          return { ...doc, id: String(_id) } as WebhooksDoc;
        },
      ),
    disableRows: async (id, webhooks) => {
      if (ids.has(id)) {
        await collection().updateOne(
          { _id: ids.get(id) },
          { $set: { webhooks } },
        );
      }
    },
  };
};

/** Plans and (with apply) performs the migration. Exported for tests. */
export const MigrateWebhooks = async (
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  mz: any,
  { apply, source }: { apply: boolean; source?: WebhooksSource },
): Promise<WebhookMigration[]> => {
  const from = source || PayloadWebhooksSource(mz);
  const plan: WebhookMigration[] = [];
  for (const doc of await from.find()) {
    if (!doc.collectionReference) {
      continue;
    }
    const groups = new Map<string, Row[]>();
    for (const row of doc.webhooks || []) {
      if (row.disabled || !row.event || !row.type) {
        continue;
      }
      if (row.type !== "rabbitmq" && !row.url) {
        continue;
      }
      const key = groupKey(row);
      groups.set(key, [...(groups.get(key) || []), row]);
    }
    let index = 0;
    let migratedRows = false;
    for (const rows of Array.from(groups.values())) {
      index++;
      const first = rows[0];
      const key = SlugifyKey(
        `${doc.friendlyName || `webhooks-${doc.collectionReference}`}-${index}`,
      );
      const existing = await mz.find({
        collection: EVENT_SUBSCRIPTIONS_SLUG,
        where: { key: { equals: key } },
        depth: 0,
        limit: 1,
        overrideAccess: true,
      });
      const entry: WebhookMigration = {
        webhooksId: doc.id,
        key,
        collection: doc.collectionReference,
        field: first.fieldReference || null,
        events: Array.from(new Set(rows.map((r) => r.event as string))),
        target: first.type === "rabbitmq" ? "rabbitmq" : SafeUrl(first.url),
        envelopeVersion:
          String(first.envelopeVersion ?? "1") === "2" ? "2" : "1",
        rows: rows.length,
        status: existing?.docs?.length ? "exists" : "create",
      };
      plan.push(entry);
      if (!apply) {
        continue;
      }
      if (entry.status === "create") {
        try {
          await mz.create({
            collection: EVENT_SUBSCRIPTIONS_SLUG,
            data: {
              key,
              description: `Migrated from admin-webhooks "${doc.friendlyName || doc.id}"`,
              enabled: true,
              collectionSlug: doc.collectionReference,
              field: entry.field,
              events: entry.events,
              targetType: first.type === "rabbitmq" ? "rabbitmq" : "http",
              url: first.type === "rabbitmq" ? null : first.url,
              envelopeVersion: entry.envelopeVersion,
            },
            overrideAccess: true,
          });
        } catch (error) {
          // One rejected subscription must not block the others: report it
          // and leave its rows enabled, so a later run can retry it.
          entry.status = "failed";
          entry.error = (error as Error)?.message || String(error);
          continue;
        }
      }
      for (const row of rows) {
        row.disabled = true;
      }
      migratedRows = true;
    }
    if (apply && migratedRows) {
      await from.disableRows(doc.id, doc.webhooks || []);
    }
  }
  return plan;
};

const main = async () => {
  dotenv.config();
  // As in server.ts: MZINGA_* names (e.g. MZINGA_SECRET) fill PAYLOAD_*.
  ApplyMzingaEnvAliases(process.env);
  const argv = process.argv.slice(2);
  const unknown = argv.filter((a) => !ARGS.includes(a));
  if (unknown.length) {
    throw new Error(`Unknown argument(s): ${unknown.join(" ")}`);
  }
  const apply = argv.includes("--apply");
  await payload.init({
    local: true,
    loggerOptions: MZingaLogger.LoggerOptions,
    secret: process.env.PAYLOAD_SECRET || "",
  });
  const log = (m: string) => MZingaLogger.Instance?.info(`[WEBHOOKS] ${m}`);
  // Apps 1.0 has no admin-webhooks collection: read MongoDB directly.
  const source = (payload.collections as any)?.[WEBHOOKS_SLUG]
    ? undefined
    : RawWebhooksSource(payload);
  const plan = await MigrateWebhooks(payload, { apply, source });
  log(`${apply ? "" : "Dry run: "}${plan.length} subscription(s) to migrate`);
  for (const p of plan) {
    log(
      `${p.status === "failed" ? `FAILED (${p.error})` : p.status === "exists" ? "skip (exists)" : apply ? "created" : "would create"} "${p.key}": ${p.collection}${p.field ? `.${p.field}` : ""} [${p.events.join(",")}] -> ${p.target} v${p.envelopeVersion} (${p.rows} row(s)${apply ? ", rows disabled" : ""})`,
    );
  }
};

if (require.main === module) {
  main()
    .catch((error) => {
      MZingaLogger.Instance?.error(
        `[WEBHOOKS] Migration failed: ${error instanceof Error ? error.message : error}`,
      );
      process.exitCode = 1;
    })
    .finally(() => {
      setTimeout(() => process.exit(process.exitCode ?? 0), 100);
    });
}
