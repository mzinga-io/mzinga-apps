import { createHash } from "crypto";
import type { CollectionConfig } from "mzinga/types";
import type { SafeAccess } from "../types";

// No server-only imports: the customEntities collection (also bundled for the
// admin UI) uses this module.

const stringified = (fn?: Function) => fn?.toString();
const transformToJSON = (field: any) => {
  return {
    ...field,
    ...(field.fields ? { fields: field.fields.map(transformToJSON) } : {}),
    tabs: field.tabs
      ? field.tabs.map((tab) => {
          return {
            ...tab,
            safeAdminCondition: stringified(tab.safeAdminCondition),
            fields: tab.fields.map(transformToJSON),
          };
        })
      : undefined,
    safeAdminCondition: stringified(field.safeAdminCondition),
    safeAdminHidden: stringified(field.safeAdminHidden),
    safeAccess: transformToSafeAccess(field.safeAccess),
    safeFilterOptions: stringified(field.safeFilterOptions),
    safeHooksBeforeChange: field.safeHooksBeforeChange?.map(stringified),
  };
};

/** The config built from a definition, with functions turned into strings. */
export const ToCollectionConfig = (data: Record<string, any>, slug: string) => {
  const fields = data.fields || [];
  const admin = data.admin || undefined;
  return {
    slug: data.slug || slug,
    safeAccess: transformToSafeAccess(data.safeAccess),
    accessByRoles: data.accessByRoles,
    versions: data.versions,
    extends: data.extends
      ? {
          ...data.extends,
          safeAdminHidden: (data.extends.admin?.hidden || "").toString(),
          access: transformToSafeAccess(data.extends.access),
        }
      : undefined,
    labels: data.labels || undefined,
    admin: {
      ...admin,
      useAsTitle: admin?.useAsTitle || "title",
    },
    upload: data.upload,
    auth: data.auth,
    // Collection settings read by Mzinga, e.g. custom.externalIdField (bulk upsert).
    ...(data.custom && typeof data.custom === "object"
      ? { custom: data.custom }
      : {}),
    fields: fields.map(transformToJSON),
  };
};
export const transformToSafeAccess = (
  access: Partial<CollectionConfig["access"]>,
): SafeAccess => {
  return access
    ? {
        admin: access.admin?.toString(),
        create: access.create?.toString(),
        read: access.read?.toString(),
        delete: access.delete?.toString(),
        update: access.update?.toString(),
        readVersions: access.readVersions?.toString(),
        unlock: access.unlock?.toString(),
      }
    : undefined;
};

/**
 * Identifies the version of a definition that an instance serves: the hash
 * of the config built from it (the sync and the instance heartbeat use it).
 */
export const DefinitionHash = (config: unknown): string =>
  createHash("sha256").update(JSON.stringify(config)).digest("hex");

/** Hash of a stored definition (`jsonDefinition.json`), the same as the sync computes. */
export const StoredDefinitionHash = (
  json: Record<string, any>,
  slug: string,
): string => DefinitionHash(ToCollectionConfig({ ...json, slug }, slug));
