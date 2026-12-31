// No imports: modules bundled in the admin UI use these names too.

/** Slugs.CustomEntities */
export const CUSTOM_ENTITIES_SLUG = "customEntities";
/** Its MongoDB collection: the slug as mongoose pluralizes it (lowercase). */
export const CUSTOM_ENTITIES_DB_COLLECTION = "customentities";
export const APPS_MIGRATIONS_COLLECTION = "apps-migrations";
export const FILE_IMPORT_STATE_ID = "custom-entity-files";
/** Request context: definition files imported together can point to each other. */
export const IMPORTED_SLUGS_CONTEXT = "customEntityImportedSlugs";
