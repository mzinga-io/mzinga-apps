/*
 * Moves application credentials from users to API clients (decision AC11).
 * For every user with an enabled API key, creates an API client named
 * "user:<email>" with the same roles and THE SAME KEY, so integrations only
 * change the header from `users API-Key <key>` to `api-clients API-Key <key>`.
 * No key is printed. Safe to re-run: users that already have a client are
 * skipped.
 *
 *   npm run apikeys:migrate                      # dry run: lists what would change
 *   npm run apikeys:migrate -- --apply           # creates the API clients
 *   npm run apikeys:migrate -- --apply --disable-user-keys
 *                                                # and turns the users' keys off
 *
 * In the container image:
 *   PAYLOAD_CONFIG_PATH=dist/mzinga.config.js node dist/scripts/migrateUserApiKeys.js
 */
import dotenv from "dotenv";
import payload from "mzinga";
// Light imports only: Slugs pulls in ConfigLoader and the admin UI styles
// before Mzinga is initialised.
import {
  API_CLIENTS_SLUG,
  ApiClientKeys,
  KEY_WRITE_CONTEXT,
} from "../utils/ApiClientKeys";
import { MZingaLogger } from "../utils/MZingaLogger";
import { ApplyMzingaEnvAliases } from "../utils/MzingaEnv";
import { RolesRegistry } from "../utils/RolesRegistry";

const ARGS = ["--apply", "--disable-user-keys"];
const USERS_SLUG = "users";

export type UserKeyMigration = {
  userId: string;
  email: string;
  clientName: string;
  roles: string[];
  droppedRoles: string[];
  status: "create" | "exists";
};

type KeyUser = {
  id: string;
  email?: string;
  roles?: string[];
  /** The plain key. */
  apiKey?: string;
};

/** Where users with an enabled key are read, and their key turned off. */
export type UserKeySource = {
  find: () => Promise<KeyUser[]>;
  disable: (id: string) => Promise<void>;
};

/** Through the users collection, while it has API keys (core decrypts them). */
export const PayloadUserKeySource = (mz: any): UserKeySource => ({
  find: async () =>
    ((
      await mz.find({
        collection: USERS_SLUG,
        where: { enableAPIKey: { equals: true } },
        depth: 0,
        overrideAccess: true,
        pagination: false,
        showHiddenFields: true,
      })
    )?.docs || []) as KeyUser[],
  disable: async (id) => {
    await mz.update({
      collection: USERS_SLUG,
      id,
      data: { enableAPIKey: false },
      overrideAccess: true,
    });
  },
});

/**
 * Straight from MongoDB, decrypting the key with the Mzinga secret: since
 * apps 1.0 the users collection has no API key fields unless they're turned
 * back on, but the stored keys stay (M2-1).
 */
export const RawUserKeySource = (mz: any): UserKeySource => {
  const collection = () => mz.db.connection.db.collection(USERS_SLUG);
  // Stored ids (ObjectId or string) by their string form, from find().
  const ids = new Map<string, unknown>();
  return {
    find: async () => {
      const docs = await collection()
        .find({ enableAPIKey: true, apiKey: { $type: "string" } })
        .project({ email: 1, roles: 1, apiKey: 1 })
        .toArray();
      const users: KeyUser[] = [];
      for (const doc of docs) {
        let apiKey: string | undefined;
        try {
          apiKey = mz.decrypt(String(doc.apiKey));
        } catch {
          apiKey = undefined;
        }
        ids.set(String(doc._id), doc._id);
        users.push({
          id: String(doc._id),
          email: doc.email,
          roles: doc.roles,
          apiKey,
        });
      }
      return users;
    },
    disable: async (id) => {
      if (ids.has(id)) {
        await collection().updateOne(
          { _id: ids.get(id) },
          { $set: { enableAPIKey: false } },
        );
      }
    },
  };
};

/** Plans and (with apply) performs the migration. Exported for tests. */
export const MigrateUserApiKeys = async (
  mz: any,
  {
    apply,
    disableUserKeys,
    source,
  }: { apply: boolean; disableUserKeys: boolean; source?: UserKeySource },
): Promise<UserKeyMigration[]> => {
  await RolesRegistry.Refresh(mz);
  const from = source || PayloadUserKeySource(mz);
  const plan: UserKeyMigration[] = [];
  for (const user of await from.find()) {
    if (!user.apiKey) {
      continue;
    }
    const clientName = `user:${user.email || user.id}`;
    const existing = await mz.find({
      collection: API_CLIENTS_SLUG,
      where: { name: { equals: clientName } },
      depth: 0,
      limit: 1,
      overrideAccess: true,
    });
    const roles: string[] = (user.roles || []).filter((r: string) =>
      RolesRegistry.IsKnown(r),
    );
    const item: UserKeyMigration = {
      userId: String(user.id),
      email: user.email,
      clientName,
      roles,
      droppedRoles: (user.roles || []).filter(
        (r: string) => !roles.includes(r),
      ),
      status: existing?.totalDocs ? "exists" : "create",
    };
    plan.push(item);
    if (!apply || item.status === "exists") {
      continue;
    }
    const key = String(user.apiKey);
    await mz.create({
      collection: API_CLIENTS_SLUG,
      data: {
        name: clientName,
        description: `Migrated from the API key of user ${user.id}.`,
        roles: roles.length ? roles : ["integration"],
        enabled: true,
        keyIndex: ApiClientKeys.Index(key, mz.secret),
        keyPrefix: ApiClientKeys.Prefix(key),
        keyCreatedAt: new Date().toISOString(),
      },
      overrideAccess: true,
      context: { [KEY_WRITE_CONTEXT]: true },
    });
    if (disableUserKeys) {
      await from.disable(String(user.id));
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
  const disableUserKeys = argv.includes("--disable-user-keys");
  if (disableUserKeys && !apply) {
    throw new Error("--disable-user-keys needs --apply");
  }
  await payload.init({
    local: true,
    loggerOptions: MZingaLogger.LoggerOptions,
    secret: process.env.PAYLOAD_SECRET || "",
  });
  const log = (m: string) => MZingaLogger.Instance?.info(`[API-KEYS] ${m}`);
  // Without user API keys (the apps 1.0 default), read MongoDB directly.
  const source = (payload.collections as any)?.[USERS_SLUG]?.config?.auth
    ?.useAPIKey
    ? undefined
    : RawUserKeySource(payload);
  const plan = await MigrateUserApiKeys(payload, {
    apply,
    disableUserKeys,
    source,
  });
  log(
    `${apply ? "" : "Dry run: "}${plan.length} user(s) with an enabled API key`,
  );
  for (const p of plan) {
    log(
      `${p.status === "exists" ? "skip (exists)" : apply ? "created" : "would create"} "${p.clientName}" roles=${p.roles.join(",") || "integration"}${p.droppedRoles.length ? ` (unknown roles dropped: ${p.droppedRoles.join(",")})` : ""}${apply && disableUserKeys && p.status === "create" ? ", user key disabled" : ""}`,
    );
  }
  if (apply) {
    log(
      "Switch each integration's header to `Authorization: api-clients API-Key <same key>`.",
    );
  }
};

if (require.main === module) {
  main()
    .catch((error) => {
      MZingaLogger.Instance?.error(
        `[API-KEYS] Migration failed: ${error instanceof Error ? error.message : error}`,
      );
      process.exitCode = 1;
    })
    .finally(() => {
      setTimeout(() => process.exit(process.exitCode ?? 0), 100);
    });
}
