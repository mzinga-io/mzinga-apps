import { MZingaLogger } from "../utils/MZingaLogger";
import type { CustomEntities } from "./CustomEntities";

/**
 * Custom entity configs: read by mzinga.config.ts on the server and served
 * to the admin UI by `GET /api/admin/custom-collections`.
 */
export const GetCustomCollections = async (
  customEntities: CustomEntities,
): Promise<unknown[]> => {
  // Errors (database unreachable) reach the caller: a config built without
  // the tenant's custom entities would silently hide their APIs.
  const results = [await customEntities.GetAll()];
  return results
    .flat()
    .map((r) => {
      if (!r.result) {
        MZingaLogger.Instance?.info(r.cause);
        return null;
      }
      return r.data;
    })
    .filter(Boolean)
    .flat();
};
