import { MZingaLogger } from "../utils/MZingaLogger";
import type { CustomEntities } from "./CustomEntities";

/**
 * Custom entity configs, as served by `GET /configs/custom-collections`.
 * mzinga.config.ts fetches this route while it builds the config.
 */
export const GetCustomCollections = async (
  customEntities: CustomEntities,
): Promise<unknown[]> => {
  const results = [];
  try {
    results.push(await customEntities.GetAll());
  } catch {
    // No custom entities available: return an empty list.
  }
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
