import { MongoClient } from "mongodb";

/**
 * Custom entity definitions are stored in the `customEntities` collection
 * (Phase 4: the collection is the source of truth, no more files). The server
 * builds its config before Mzinga connects to the database, so this store
 * reads them with its own client.
 */
export type StoredDefinition = {
  slug: string;
  /** The JSON definition as saved in the collection (`jsonDefinition.json`). */
  definition: Record<string, any>;
};

/** Which definition files were moved into the collection (see ImportCustomEntityFiles). */
export type FileImportState = {
  importedSlugs: string[];
};

export interface CustomEntitiesStore {
  /** Published definitions (drafts are never applied). */
  LoadDefinitions(): Promise<StoredDefinition[]>;
  LoadFileImportState(): Promise<FileImportState | null>;
  SaveFileImportState(state: FileImportState): Promise<void>;
}

// server.ts loads this module before Mzinga starts: no collection or config
// imports (they pull admin components).
/** Slugs.CustomEntities */
export const CUSTOM_ENTITIES_SLUG = "customEntities";
/** Its MongoDB collection: the slug as mongoose pluralizes it (lowercase). */
export const CUSTOM_ENTITIES_DB_COLLECTION = "customentities";
export const APPS_MIGRATIONS_COLLECTION = "apps-migrations";
export const FILE_IMPORT_STATE_ID = "custom-entity-files";

export const ToStoredDefinition = (doc: any): StoredDefinition | null => {
  const definition = doc?.jsonDefinition?.json;
  if (!definition || typeof definition !== "object") {
    return null;
  }
  const slug = definition.slug || doc.slug;
  return slug ? { slug, definition: { ...definition, slug } } : null;
};

export class MongoCustomEntitiesStore implements CustomEntitiesStore {
  private client?: Promise<MongoClient>;

  constructor(private readonly uri: string | undefined = process.env.MONGODB_URI) {}

  private async db() {
    if (!this.uri) {
      throw new Error("MONGODB_URI is not set: custom entities can't be loaded");
    }
    this.client ??= MongoClient.connect(this.uri).catch((error) => {
      this.client = undefined;
      throw error;
    });
    return (await this.client).db();
  }

  async LoadDefinitions(): Promise<StoredDefinition[]> {
    const db = await this.db();
    const docs = await db
      .collection(CUSTOM_ENTITIES_DB_COLLECTION)
      .find({ _status: { $ne: "draft" } })
      .toArray();
    return docs.map(ToStoredDefinition).filter(Boolean);
  }

  async LoadFileImportState(): Promise<FileImportState | null> {
    const db = await this.db();
    const state = await db
      .collection<{ _id: string; importedSlugs?: string[] }>(APPS_MIGRATIONS_COLLECTION)
      .findOne({ _id: FILE_IMPORT_STATE_ID });
    return state ? { importedSlugs: state.importedSlugs || [] } : null;
  }

  async SaveFileImportState(state: FileImportState): Promise<void> {
    const db = await this.db();
    await db
      .collection<{ _id: string }>(APPS_MIGRATIONS_COLLECTION)
      .updateOne(
        { _id: FILE_IMPORT_STATE_ID },
        { $set: { importedSlugs: state.importedSlugs, updatedAt: new Date() } },
        { upsert: true },
      );
  }

  async Close(): Promise<void> {
    const client = await this.client?.catch(() => undefined);
    this.client = undefined;
    await client?.close();
  }
}
