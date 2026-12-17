import { GetCustomCollections } from "./CustomCollections";
import { CustomEntities } from "./CustomEntities";

// Server only: aliased to an empty module in the admin bundle (see the webpack
// settings in mzinga.config.ts). The browser asks GET /api/admin/custom-collections.

let shared: CustomEntities | null = null;

/** The custom entity definitions of this tenant, shared by the config, the sync and the endpoint. */
export const SharedCustomEntities = (): CustomEntities => {
  shared ??= new CustomEntities(process.env.TENANT);
  return shared;
};

/**
 * Custom entity configs read from the database. Throws when the database
 * can't be read: a config built without the tenant's custom entities would
 * silently hide their APIs.
 */
export const LoadCustomCollections = async (): Promise<unknown[]> =>
  // The same plain JSON the config received over HTTP in 1.x (no undefined
  // properties, no functions): the transforms expect it.
  JSON.parse(JSON.stringify(await GetCustomCollections(SharedCustomEntities())));
