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

/** Plans and (with apply) performs the migration. Exported for tests. */
export const MigrateUserApiKeys = async (
  mz: any,
  { apply, disableUserKeys }: { apply: boolean; disableUserKeys: boolean },
): Promise<UserKeyMigration[]> => {
  await RolesRegistry.Refresh(mz);
  const users = await mz.find({
    collection: USERS_SLUG,
    where: { enableAPIKey: { equals: true } },
    depth: 0,
    overrideAccess: true,
    pagination: false,
    showHiddenFields: true,
  });
  const plan: UserKeyMigration[] = [];
  for (const user of users?.docs || []) {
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
      droppedRoles: (user.roles || []).filter((r: string) => !roles.includes(r)),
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
      await mz.update({
        collection: USERS_SLUG,
        id: user.id,
        data: { enableAPIKey: false },
        overrideAccess: true,
      });
    }
  }
  return plan;
};

const main = async () => {
  dotenv.config();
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
  const plan = await MigrateUserApiKeys(payload, { apply, disableUserKeys });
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
