/*
 * Lists the mistakes in the custom entity definitions that are stored, for
 * example before an upgrade to 2.7: definitions saved earlier weren't checked
 * field by field. They keep working as they did, but have to be corrected
 * when they are saved again. Changes nothing.
 *
 *   npm run entities:check
 *
 * In the container image:
 *   MZINGA_CONFIG_PATH=dist/mzinga.config.js node dist/scripts/checkCustomEntities.js
 *
 * Exit code 0 when there are no mistakes, 1 when there are, 2 when the check
 * couldn't run.
 */
// Must stay the first import: other modules read the environment when loaded.
import "../mzingaEnv";
import payload, { type Payload } from "mzinga";
import { CUSTOM_ENTITIES_SLUG } from "../customizations/CustomEntitiesConstants";
import type { DefinitionProblem } from "../customizations/DefinitionProblems";
import { MZingaLogger } from "../utils/MZingaLogger";

export type CheckedDefinition = {
  slug: string;
  status: string;
  problems: DefinitionProblem[];
};

/** Every stored definition, drafts included, with its mistakes. */
export const CheckCustomEntities = async (
  mz: Payload,
): Promise<CheckedDefinition[]> => {
  // It needs the backoffice's components, which only load after payload.init.
  const { FindDefinitionProblems } =
    await import("../customizations/ValidateDefinition");
  const { docs } = await mz.find({
    collection: CUSTOM_ENTITIES_SLUG,
    depth: 0,
    pagination: false,
    overrideAccess: true,
    sort: "slug",
  });
  const checked: CheckedDefinition[] = [];
  for (const doc of docs as any[]) {
    const definition = doc.jsonDefinition?.json;
    const slug = doc.slug || definition?.slug || String(doc.id);
    checked.push({
      slug,
      status: doc._status || "published",
      problems: definition
        ? await FindDefinitionProblems(mz, definition, { slug, id: doc.id })
        : [{ path: "", message: "The definition is empty." }],
    });
  }
  return checked;
};

const main = async (): Promise<number> => {
  await payload.init({
    local: true,
    loggerOptions: MZingaLogger.LoggerOptions,
    secret: process.env.PAYLOAD_SECRET || "",
  });
  const { RolesRegistry } = await import("../utils/RolesRegistry");
  await RolesRegistry.Refresh(payload);
  const checked = await CheckCustomEntities(payload);
  const wrong = checked.filter(({ problems }) => problems.length);
  const log = (m: string) => MZingaLogger.Instance?.info(`[ENTITIES] ${m}`);
  log(`${checked.length} definition(s) checked, ${wrong.length} with mistakes`);
  for (const { slug, status, problems } of wrong) {
    for (const { message } of problems) {
      log(`"${slug}" (${status}): ${message}`);
    }
  }
  return wrong.length ? 1 : 0;
};

if (require.main === module) {
  main()
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error) => {
      MZingaLogger.Instance?.error(
        `[ENTITIES] The check failed: ${error instanceof Error ? error.message : error}`,
      );
      process.exitCode = 2;
    })
    .finally(() => {
      setTimeout(() => process.exit(process.exitCode ?? 0), 100);
    });
}
