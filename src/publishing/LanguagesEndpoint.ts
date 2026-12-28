import type { Response } from "express";
import type { Endpoint } from "mzinga/config";
import type { PayloadRequest } from "mzinga/types";
import { MZingaLogger } from "../utils/MZingaLogger";
import { StateOfLanguages } from "./PublishByLanguage";
import { PublishedCollectionOf } from "./PublishingCollections";

/**
 * GET /api/<slug>/:id/languages: which languages of a document are on the
 * site, and which have changes. For whoever may see its versions.
 */
export const LanguagesEndpoint: Endpoint = {
  path: "/:id/languages",
  method: "get",
  handler: async (req: PayloadRequest, res: Response) => {
    const { payload } = req;
    const { config } = req.collection!;
    const collection = PublishedCollectionOf(config);
    const { localization } = payload.config;
    if (!collection || !localization) {
      res.status(404).json({ message: "Not found" });
      return;
    }
    const { id } = req.params;
    try {
      // With the caller's rights: who can't see the drafts gets nothing.
      const { docs } = await payload.findVersions({
        collection: config.slug as any,
        where: { parent: { equals: id } },
        sort: "-updatedAt",
        limit: 1,
        depth: 0,
        overrideAccess: false,
        user: req.user,
      });
      const where = { id: { equals: id } };
      const published: any = await payload.db.findOne({
        collection: config.slug,
        where,
        req,
      });
      if (!docs.length || !published) {
        res.status(404).json({ message: "Not found" });
        return;
      }
      const [version]: any[] = (
        await payload.db.findVersions({
          collection: config.slug,
          where: { parent: { equals: id } },
          sort: "-updatedAt",
          limit: 1,
          req,
        })
      ).docs;
      const isNewer =
        new Date(version.updatedAt) > new Date(published.updatedAt);
      const { languages, sharedChanges } = StateOfLanguages(
        collection,
        isNewer ? version.version : published,
        published,
        localization.localeCodes,
      );
      res.json({
        languages: localization.locales.map((locale: any) => ({
          code: locale.code,
          label: locale.label,
          state: languages[locale.code],
        })),
        sharedChanges,
      });
    } catch (error: any) {
      const status = error?.status || 500;
      if (status >= 500) {
        MZingaLogger.Instance?.error(error);
      }
      res.status(status).json({
        message: status < 500 ? error.message : "Something went wrong.",
      });
    }
  },
};
