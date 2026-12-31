import type { Payload } from "mzinga";
import { MZingaLogger } from "../utils/MZingaLogger";
import type { CustomEntities } from "./CustomEntities";
import { CUSTOM_ENTITIES_SLUG } from "./CustomEntitiesStore";
import { IMPORTED_SLUGS_CONTEXT } from "./CustomEntitiesConstants";

export type FileImportResult = {
  imported: string[];
  /** Files whose slug already has a published definition: the collection wins. */
  superseded: string[];
  /** Not imported (invalid, or a draft with the same slug): still read from the file. */
  failed: { slug: string; reason: string }[];
};

/**
 * Moves the definition files of a 1.x tenant (`definitions`, `drops`,
 * `payloads`) into the `customEntities` collection, once per file. Imported
 * and superseded slugs are recorded, so their files are never read again,
 * even if the definition is deleted later. Files that can't be imported keep
 * being read, as in 1.x, and are retried at the next start.
 */
export const ImportCustomEntityFiles = async (
  payload: Payload,
  customEntities: CustomEntities,
): Promise<FileImportResult> => {
  const result: FileImportResult = { imported: [], superseded: [], failed: [] };
  const files = await customEntities.LoadFileDefinitions();
  if (!files.length) {
    return result;
  }
  const store = customEntities.Store;
  const state = (await store.LoadFileImportState()) || { importedSlugs: [] };
  const done = new Set(state.importedSlugs);
  const published = new Set((await store.LoadDefinitions()).map((d) => d.slug));

  for (const file of files) {
    if (done.has(file.slug)) {
      continue;
    }
    if (published.has(file.slug)) {
      result.superseded.push(file.slug);
      done.add(file.slug);
      continue;
    }
    try {
      await payload.create({
        collection: CUSTOM_ENTITIES_SLUG,
        data: {
          name: file.definition.labels?.plural || file.slug,
          slug: file.slug,
          jsonDefinition: { json: file.definition },
          _status: "published",
        },
        draft: false,
        overrideAccess: true,
        context: {
          customEntityFileImport: file.source,
          [IMPORTED_SLUGS_CONTEXT]: files
            .filter(({ definition }) => !definition.extends)
            .map(({ slug }) => slug),
        },
      });
      result.imported.push(file.slug);
      done.add(file.slug);
    } catch (error) {
      result.failed.push({
        slug: file.slug,
        reason: (error as Error)?.message || String(error),
      });
    }
  }

  await store.SaveFileImportState({ importedSlugs: Array.from(done) });
  const log = MZingaLogger.Instance;
  if (result.imported.length) {
    log?.info(
      `[CUSTOM-ENTITIES] Moved definition files into the customEntities collection: ${result.imported.join(", ")}`,
    );
  }
  if (result.superseded.length) {
    log?.info(
      `[CUSTOM-ENTITIES] Definition files ignored, the collection already has them: ${result.superseded.join(", ")}`,
    );
  }
  for (const { slug, reason } of result.failed) {
    log?.warn(
      `[CUSTOM-ENTITIES] Could not move "${slug}" into the customEntities collection, still read from its file: ${reason}`,
    );
  }
  return result;
};
