import {
  Publication,
  Publish,
  PUBLISH_MODES,
  PUBLISHED_LANGUAGES,
  PublishedCollection,
  PublishMode,
} from "./PublishByLanguage";
import { PublishedCollectionOf } from "./PublishingCollections";

/**
 * Publishes each language on its own (K54), where every write arrives with
 * all its languages: REST, GraphQL, the Local API, changes of many documents
 * and versions that are restored.
 */
type Adapter = (args: any) => any;

/** `?publish=all` on a request, or `context.publish` in the Local API. */
const modeOf = (req: any, collection: string): PublishMode | undefined => {
  const asked =
    req?.context?.publish ??
    // Not for the other documents that hooks change with the same request.
    (req?.collection?.config?.slug === collection
      ? req?.query?.publish
      : undefined);
  return PUBLISH_MODES.includes(asked) ? asked : undefined;
};

const draftKey = (collection: string, id: unknown) => `${collection}/${id}`;

export const WithPublishByLanguage =
  (create: Adapter): Adapter =>
  (args) => {
    const db = create(args);
    const { create: insert, createVersion, updateOne } = db;
    /** Drafts to write after core has saved the version that is published. */
    const drafts = new WeakMap<object, Map<string, any>>();

    const collectionOf = (slug: string): PublishedCollection | undefined =>
      PublishedCollectionOf(db.payload?.collections?.[slug]?.config);
    const languagesOf = (): string[] =>
      db.payload?.config?.localization?.localeCodes || [];

    db.create = async (write: any) => {
      const collection = collectionOf(write.collection);
      if (!collection) {
        return insert.call(db, write);
      }
      const { published } = Publish(collection, {
        incoming: { ...write.data, [PUBLISHED_LANGUAGES]: undefined },
        published: null,
        languages: languagesOf(),
        mode: "all",
      });
      return insert.call(db, { ...write, data: published });
    };

    db.updateOne = async (write: any) => {
      const { id, locale, req } = write;
      const collection = collectionOf(write.collection);
      const current =
        collection &&
        (await db.findOne({
          collection: write.collection,
          req,
          where: id ? { id: { equals: id } } : write.where,
        }));
      if (!current) {
        return updateOne.call(db, write);
      }
      const {
        docs: [newest],
      } = await db.findVersions({
        collection: write.collection,
        limit: 1,
        pagination: false,
        req,
        sort: "-updatedAt",
        where: {
          and: [
            { parent: { equals: current.id } },
            { "version._status": { equals: "draft" } },
            { updatedAt: { greater_than: current.updatedAt } },
          ],
        },
      });
      const { published, draft }: Publication = Publish(collection, {
        incoming: write.data,
        newest: newest?.version,
        published: current,
        // "all" and "*" are every language.
        language: locale,
        languages: languagesOf(),
        mode: modeOf(req, write.collection),
      });
      const result = await updateOne.call(db, { ...write, data: published });
      if (draft && req) {
        const own = drafts.get(req) || new Map();
        drafts.set(req, own);
        const versionData = { ...draft };
        delete versionData.id;
        delete versionData._id;
        own.set(draftKey(write.collection, result.id), {
          autosave: false,
          collectionSlug: write.collection,
          createdAt: result.createdAt,
          parent: result.id,
          req,
          // Newer than what is published: this is what makes it a draft.
          updatedAt: new Date(
            new Date(result.updatedAt).getTime() + 1,
          ).toISOString(),
          versionData,
        });
      }
      return result;
    };

    db.createVersion = async (write: any) => {
      const result = await createVersion.call(db, write);
      const own = write.req && drafts.get(write.req);
      const key = draftKey(write.collectionSlug, write.parent);
      const draft = own?.get(key);
      if (draft) {
        own.delete(key);
        await createVersion.call(db, draft);
      }
      return result;
    };
    return db;
  };
