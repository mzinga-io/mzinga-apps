import type { Endpoint } from "mzinga/config";
import { LoadCustomCollections } from "../customizations/ServerCustomCollections";
import { MZingaLogger } from "../utils/MZingaLogger";

export const CUSTOM_COLLECTIONS_PATH = "/admin/custom-collections";

/**
 * `GET /api/admin/custom-collections`: the custom entity configs the admin UI
 * needs to show custom entities. Logged-in users only (decision LR3 / item 8d):
 * the definitions describe the tenant's data model and access rules.
 */
export const customCollectionsEndpoints: Endpoint[] = [
  {
    path: CUSTOM_COLLECTIONS_PATH,
    method: "get",
    handler: async (req, res) => {
      if (!req.user) {
        res
          .status(401)
          .json({
            errors: [{ message: "Log in to read the custom entities" }],
          });
        return;
      }
      try {
        res.set("Cache-Control", "no-store");
        res.status(200).json(await LoadCustomCollections());
      } catch (error) {
        MZingaLogger.Instance?.error(
          `[CONFIG] Custom entities couldn't be read: ${(error as Error)?.message}`,
        );
        res
          .status(503)
          .json({ errors: [{ message: "Custom entities couldn't be read" }] });
      }
    },
  },
];
