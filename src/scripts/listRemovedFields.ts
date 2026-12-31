/*
 * Lists the fields that the API leaves out from 2.7 on: values in the
 * database whose field was removed or renamed, or is hidden by an extension.
 * Run it before the upgrade, and check that no site or integration reads one
 * of them. Changes nothing.
 *
 *   npm run entities:removed-fields
 *
 * In the container image:
 *   MZINGA_CONFIG_PATH=dist/mzinga.config.js node dist/scripts/listRemovedFields.js
 *
 * Exit code 0 when there are none, 1 when there are, 2 when the list couldn't
 * be made.
 */
// Must stay the first import: other modules read the environment when loaded.
import "../mzingaEnv";
import payload from "mzinga";
import { CustomEntities } from "../customizations/CustomEntities";
import { CustomEntitiesSync } from "../customizations/CustomEntitiesSync";
import { IsLiveRegistrationEnabled } from "../customizations/LiveCustomEntities";
import { FindRemovedFields } from "../removedFields/FindRemovedFields";
import { MZingaLogger } from "../utils/MZingaLogger";

const main = async (): Promise<number> => {
  await payload.init({
    local: true,
    loggerOptions: MZingaLogger.LoggerOptions,
    secret: process.env.PAYLOAD_SECRET || "",
  });
  const { RolesRegistry } = await import("../utils/RolesRegistry");
  await RolesRegistry.Refresh(payload);
  if (IsLiveRegistrationEnabled(process.env)) {
    // Plain custom entities aren't part of the configuration.
    await new CustomEntitiesSync(new CustomEntities(), {
      intervalMs: 0,
    }).Start(payload);
  }
  const found = await FindRemovedFields(payload);
  const log = (m: string) => MZingaLogger.Instance?.info(`[ENTITIES] ${m}`);
  log(
    found.length
      ? `${found.length} field(s) that the API leaves out:`
      : "No removed or hidden field has values in the database",
  );
  for (const { collection, path, records } of found) {
    log(`"${collection}": "${path}", in ${records} record(s)`);
  }
  return found.length ? 1 : 0;
};

if (require.main === module) {
  main()
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error) => {
      MZingaLogger.Instance?.error(
        `[ENTITIES] The list couldn't be made: ${error instanceof Error ? error.message : error}`,
      );
      process.exitCode = 2;
    })
    .finally(() => {
      setTimeout(() => process.exit(process.exitCode ?? 0), 100);
    });
}
