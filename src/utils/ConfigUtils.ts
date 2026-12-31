import { cachePlugin } from "@aengz/payload-redis-cache";
import { openAPIPlugin } from "@mzinga/openapi";
import formBuilder from "@mzinga/plugin-form-builder";
import seo from "@mzinga/plugin-seo";
import { exportCollectionsPlugin } from "@mzinga/plugin-export-collections";
import {
  OIDCLoginButtonPlugin,
  OIDCStrategyPlugin,
  readSettings,
} from "@mzinga/plugin-oidc";
import payload from "mzinga";
import type { Config, SanitizedConfig } from "mzinga/config";
import sanitizeCollection from "mzinga/dist/collections/config/sanitize";
import collectionSchema from "mzinga/dist/collections/config/schema";
import { Plugin } from "mzinga/dist/config/types";
import type {
  ArrayField,
  FieldBase,
  GroupField,
  RelationshipField,
  UploadField,
} from "mzinga/dist/fields/config/types";
import type {
  CollectionConfig,
  Field,
  SanitizedCollectionConfig,
} from "mzinga/types";
import { Slugs } from "../collections/Slugs";
import { ConfigLoader } from "../configs";
import { bySlugEndpoints } from "../endpoints";
import {
  IsPrivateField,
  PublishDateField,
  SlugField,
  SummaryField,
  TagsField,
} from "../fields";
import { RichTextHooks } from "../hooks/RichTextHooks";
import { WebHooks } from "../hooks/WebHooks";
import { PIPELINE_CREDENTIALS_SLUG } from "../pipelines/CredentialModel";
import {
  ArePipelinesEnabled,
  PIPELINES_SLUG,
} from "../pipelines/PipelineModel";
import { PIPELINE_PREVIEW_ENDPOINT } from "../pipelines/PipelinePreview";
import { PIPELINE_RUN_ENDPOINTS } from "../pipelines/PipelineRunEndpoints";
import { GetIngestionSettings } from "../ingestion/IngestionSettings";
import { TranslationEndpoints } from "../translation/TranslationEndpoints";
import { ChangeEndpoint } from "../ingestion/ChangeEndpoint";
import { SaveFileEndpoint } from "../ingestion/SaveFileEndpoint";
import { UpsertEndpoint } from "../ingestion/UpsertEndpoint";
import type {
  AccessByRoles,
  CollectionConfigWithExtends,
  CustomComponents,
  FieldWithSafeAccess,
  InstanceConfig,
  SafeAccess,
} from "../types";
import { AccessUtils, IsOnlyPipelinesAdmin } from "./AccessUtils";
import { CollectionCatalog } from "./CollectionCatalog";
import { EnvUtils } from "./EnvUtils";
import { MZingaLogger } from "./MZingaLogger";
import {
  API_CLIENT_OIDC_STRATEGY,
  API_CLIENTS_SLUG,
  ApiClientKeys,
} from "./ApiClientKeys";
import { RolesRegistry } from "./RolesRegistry";
import { RolesUtils } from "./RolesUtils";
import { SlugUtils } from "./SlugUtils";
import { CloudStoragePlugin } from "../storage/CloudStoragePlugin";
import { ServeModes } from "./ServeMode";
import { TextUtils } from "./TextUtils";
import { MoveLegacyFieldOptions } from "./LegacyFieldOptions";

declare type CollectionGraph = {
  [key: string]: CollectionConfigWithExtends[];
};
const CollectionGraphKeys = {
  NoRelation: "0",
  BaseEntity: "10",
  CustomEntity: "100",
};
const noOp = function () {}.toString();
// Collection operations that get a staff-only default when
// the definition doesn't set them (unless CUSTOM_ENTITIES_DEFAULT_ACCESS=open).
const CUSTOM_ENTITY_OPERATIONS = [
  "create",
  "read",
  "update",
  "delete",
  "readVersions",
  "unlock",
];
const evaluateSafeFn = (safeFn: string) => {
  return eval(`(${safeFn || noOp})`);
};
export class ConfigUtils {
  private collections: CollectionConfig[];
  config: InstanceConfig;
  customComponents: CustomComponents;
  webHooks: WebHooks;
  static instance: ConfigUtils;
  constructor(
    collections: CollectionConfig[],
    additionalConfig?: InstanceConfig,
    customComponents?: CustomComponents,
  ) {
    this.config = new ConfigLoader(additionalConfig).Load();
    this.webHooks = new WebHooks(this.config.Env, undefined, {
      supportsCollectionAfterError: ConfigUtils.SupportsCollectionAfterError(),
    });
    this.collections = collections;
    this.customComponents = customComponents;
    ConfigUtils.instance = this;
  }
  /** True when the installed core accepts hooks.afterError on collections (not the case up to 1.0.5). */
  static SupportsCollectionAfterError(): boolean {
    const { error } = collectionSchema.validate({
      slug: "webhooks-feature-check",
      fields: [],
      hooks: { afterError: () => undefined },
    });
    return !error?.details?.some(
      (detail) => detail.path.join(".") === "hooks.afterError",
    );
  }
  GetCookiePrefix(): string {
    return SlugUtils.Slugify(this.config.Env?.TENANT || "mzinga");
  }
  ToggleHiddenFields(fields: Field[], hiddenFields: string[]): Field[] {
    const result = hiddenFields?.length
      ? fields.filter((field) => {
          return (field as FieldBase).name
            ? !hiddenFields.includes((field as FieldBase).name)
            : field;
        })
      : fields;
    return result;
  }
  /**
   * Turns the JSON-safe keys of a custom entity field (`safeAccess`,
   * `safeAdminCondition`, `safeHooksBeforeChange`, ...) into real config,
   * recursively for sub-fields and tabs. `nested` is true for sub-fields:
   * the rich text serialization hook only applies to top-level fields, which
   * are the only ones that get a `<name>Serialized` sibling.
   */
  TransformToField(_field: Field, nested = false) {
    const field = { ..._field };
    const safeAccess = (field as FieldWithSafeAccess).safeAccess;
    if (safeAccess) {
      (field as FieldBase).access = this.TransformToAccess(safeAccess);
      delete (field as FieldWithSafeAccess).safeAccess;
    }
    const safeAdminCondition = (field as FieldWithSafeAccess)
      .safeAdminCondition;
    if (safeAdminCondition) {
      field.admin = {
        ...field.admin,
        condition: evaluateSafeFn(safeAdminCondition),
      };
      delete (field as FieldWithSafeAccess).safeAdminCondition;
    }
    if (field.type === "richText" && !nested) {
      (field as FieldBase).hooks = {
        ...(field as FieldBase).hooks,
        beforeChange: ((field as FieldBase).hooks?.beforeChange || []).concat([
          ({ data, field, value }) => {
            const currentData = [].concat(data[field.name]);
            const result = [];
            for (const node of currentData) {
              result.push({
                html: TextUtils.Serialize(node.children),
                internalLinks: TextUtils.GetInternalLinks(node.children),
              });
            }
            data[`${field.name}Serialized`] = result;
            return value;
          },
        ]),
      };
    }
    const safeHooksBeforeChange = (field as FieldWithSafeAccess)
      .safeHooksBeforeChange;
    if (safeHooksBeforeChange) {
      (field as FieldBase).hooks = {
        ...(field as FieldBase).hooks,
        beforeChange: ((field as FieldBase).hooks?.beforeChange || []).concat(
          safeHooksBeforeChange.map(evaluateSafeFn),
        ),
      };
      delete (field as FieldWithSafeAccess).safeHooksBeforeChange;
    }
    const safeFilterOptions = (field as FieldWithSafeAccess).safeFilterOptions;
    if (safeFilterOptions) {
      (field as UploadField).filterOptions = evaluateSafeFn(safeFilterOptions);
      delete (field as FieldWithSafeAccess).safeFilterOptions;
    }

    const readValueFromField = (field as FieldWithSafeAccess)
      .readValueFromField;
    if (readValueFromField) {
      const fieldParts = readValueFromField.split(".");
      (field as FieldBase).hooks = {
        ...(field as FieldBase).hooks,
        beforeChange: ((field as FieldBase).hooks?.beforeChange || []).concat([
          ({ data }) => {
            let value = data;
            for (const part of fieldParts) {
              if (!value) {
                return value;
              }
              value = value[part];
            }
            return value;
          },
        ]),
      };
      delete (field as FieldWithSafeAccess).readValueFromField;
    }

    if (Array.isArray((field as any).fields)) {
      (field as any).fields = (field as any).fields.map((subField) =>
        this.TransformToField(subField, true),
      );
    }
    if (Array.isArray((field as any).tabs)) {
      (field as any).tabs = (field as any).tabs.map((tab) => {
        const result = {
          ...tab,
          admin: {
            condition: tab.safeAdminCondition
              ? evaluateSafeFn(tab.safeAdminCondition)
              : undefined,
          },
          fields: (tab as any).fields.map((field) =>
            this.TransformToField(field),
          ),
        };
        delete result.safeAdminCondition;
        return result;
      });
    }
    if (Object.prototype.hasOwnProperty.call(field, "group")) {
      (field as any).group = (field as any).group.map((group) => {
        const result = {
          ...group,
          admin: {
            condition: group.safeAdminCondition
              ? evaluateSafeFn(group.safeAdminCondition)
              : undefined,
          },
          fields: (group as any).fields.map((field) =>
            this.TransformToField(field),
          ),
        };
        delete result.safeAdminCondition;
        return result;
      });
    }
    return field;
  }
  TransformFromRolesToAccess(accessRoles: AccessByRoles): SafeAccess {
    const fromRolesToAccess = (roles) => {
      if (!roles) {
        return null;
      }
      // JSON.stringify quotes and escapes the role name, so names containing
      // quotes can't break (or inject into) the generated function.
      const rolesAsCondition = roles
        .filter((r) => Boolean(r))
        .map((r) => `args.req?.user?.roles?.includes(${JSON.stringify(r)})`);
      return `(args) => {
        return ${rolesAsCondition.join(" || ")}
      }`;
    };
    return {
      admin: fromRolesToAccess(accessRoles.admin),
      read: fromRolesToAccess(accessRoles.read),
      delete: fromRolesToAccess(accessRoles.delete),
      update: fromRolesToAccess(accessRoles.update),
      create: fromRolesToAccess(accessRoles.create),
      readVersions: fromRolesToAccess(accessRoles.readVersions),
      unlock: fromRolesToAccess(accessRoles.unlock),
    };
  }
  TransformToAccess(sourceAccess: any, fallbackAccess: any = {}): any {
    const result = {};
    for (const key of Object.keys({
      ...sourceAccess,
      ...fallbackAccess,
    })) {
      const fallback = fallbackAccess[key];
      // A fallback function (from a collection's own config) is kept as it
      // is: compiled for ES2015 or later, its source can be a method
      // (`read({ req }) {...}`), which doesn't evaluate as an expression.
      result[key] =
        !sourceAccess[key] && typeof fallback === "function"
          ? fallback
          : evaluateSafeFn(sourceAccess[key] || (fallback || noOp).toString());
    }
    return result;
  }
  FilterInvalidRelationships(
    collections: CollectionConfig[] | SanitizedCollectionConfig[],
  ) {
    const check = (fields: Field[]) => {
      fields.forEach((field, idx, array) => {
        const relationTo = (field as any).relationTo;
        const fields = (field as any).fields;
        const tabs = (field as any).tabs;
        const group = (field as any).group;
        if (relationTo) {
          const relationToAsArray = !Array.isArray(relationTo)
            ? [relationTo]
            : relationTo;
          relationToAsArray.forEach((r) => {
            const hasCollectionWithRelationToSlug = collections.find(
              (c) => c.slug === r,
            );
            if (!hasCollectionWithRelationToSlug) {
              array.splice(idx, 1);
            }
          });
        }
        if (tabs) {
          check(tabs.fields || []);
        }
        if (group) {
          check(group.fields || []);
        }
        if (fields) {
          check(fields);
        }
      });
    };
    collections.filter(Boolean).forEach((collection) => {
      check(collection.fields);
    });
    return collections;
  }
  /**
   * Operations that a custom entity definition doesn't set are staff only
   * (closed, the default since Mzinga apps 2.0). `CUSTOM_ENTITIES_DEFAULT_ACCESS=open`
   * keeps the 1.x behaviour for one more major: core's default (any
   * logged-in user) when the definition has no `accessByRoles`, nobody when
   * it has.
   */
  IsCustomEntitiesDefaultAccessClosed(): boolean {
    const value =
      this.config?.Env?.CUSTOM_ENTITIES_DEFAULT_ACCESS ??
      process.env.CUSTOM_ENTITIES_DEFAULT_ACCESS;
    return (value || "").trim().toLowerCase() !== "open";
  }
  /** Operations a definition sets through `safeAccess` or `accessByRoles`. */
  static GetExplicitAccessOperations(
    collection: CollectionConfigWithExtends,
  ): string[] {
    const fromSafeAccess = Object.keys(collection.safeAccess || {}).filter(
      (k) => Boolean(collection.safeAccess[k]),
    );
    const fromRoles = Object.keys(collection.accessByRoles || {}).filter((k) =>
      Array.isArray(collection.accessByRoles[k]),
    );
    return Array.from(new Set([...fromSafeAccess, ...fromRoles]));
  }
  /**
   * Role names used in `accessByRoles` (entity or `extends`) that aren't
   * roles (built-in or in the `roles` collection). They would silently match
   * nobody.
   */
  GetUnknownRoles(collection: CollectionConfigWithExtends): string[] {
    return RolesUtils.GetUsedRoles(collection).filter(
      (r) => !RolesRegistry.IsKnown(r),
    );
  }
  TransformCollection(
    config: Config | SanitizedConfig,
    collection: CollectionConfigWithExtends,
  ) {
    const result = Object.assign({}, collection);
    // Definitions written for 0.x: options core 2.0 accepts only under `admin`.
    if (Array.isArray(result.fields)) {
      result.fields = MoveLegacyFieldOptions(result.fields);
    }
    if (result.extends && Array.isArray(result.extends.fields)) {
      result.extends = {
        ...result.extends,
        fields: MoveLegacyFieldOptions(result.extends.fields),
      };
    }
    const { extends: _extends } = result;
    if (_extends) {
      const extendFromCollectionKey = _extends.collection;
      const extendBaseCollection = config.collections.find(
        (c) => c.slug === extendFromCollectionKey,
      );
      if (extendBaseCollection) {
        if (_extends.access) {
          extendBaseCollection.access = this.TransformToAccess(
            _extends.access,
            extendBaseCollection.access,
          );
        }
        if (_extends.accessByRoles) {
          extendBaseCollection.access = this.TransformToAccess(
            this.TransformFromRolesToAccess(_extends.accessByRoles),
            extendBaseCollection.access,
          );
        }

        extendBaseCollection.labels =
          _extends.labels || extendBaseCollection.labels;
        extendBaseCollection.admin = {
          ...extendBaseCollection.admin,
          ..._extends.admin,
        };
        // As JSON, `admin.hidden` can be a function in a text. Definitions are
        // loaded with it in `safeAdminHidden` (DefinitionConfig).
        const hidden = _extends.safeAdminHidden || _extends.admin?.hidden;
        if (typeof hidden === "string" && hidden) {
          extendBaseCollection.admin.hidden = evaluateSafeFn(hidden);
        }
        delete _extends.safeAdminHidden;
        extendBaseCollection.fields = this.ToggleHiddenFields(
          extendBaseCollection.fields,
          _extends.hiddenFields,
        ).concat(
          (_extends.fields || []).map((f) => this.TransformToField(f as Field)),
        );
      }
      return extendBaseCollection;
    }
    const explicitOperations = ConfigUtils.GetExplicitAccessOperations(result);
    result.access = this.TransformToAccess(result.safeAccess);
    if (result.accessByRoles) {
      result.access = this.TransformToAccess(
        this.TransformFromRolesToAccess(result.accessByRoles),
        result.access,
      );
      delete result.accessByRoles;
    }
    delete result.safeAccess;
    if (this.IsCustomEntitiesDefaultAccessClosed()) {
      // Operations the definition doesn't set go to staff only, instead of
      // core's default (any logged-in user) or, with accessByRoles, nobody.
      const staffOnly = new AccessUtils().GetIsStaff;
      for (const operation of CUSTOM_ENTITY_OPERATIONS) {
        if (!explicitOperations.includes(operation)) {
          result.access[operation] = staffOnly;
        }
      }
    }
    result.fields
      .filter((f) => f.type === "richText")
      .map((f) => {
        if (
          result.fields.find(
            (r) =>
              (r as FieldBase).name === `${(f as FieldBase).name}Serialized`,
          )
        ) {
          return;
        }
        result.fields.push({
          type: "json",
          name: `${(f as FieldBase).name}Serialized`,
          admin: {
            hidden: true,
          },
        });
      });
    result.fields = result.fields.map((field) => this.TransformToField(field));
    return result;
  }
  FilterValidCollections(
    config: Config | SanitizedConfig,
    incomingCollections: CollectionConfigWithExtends[],
  ) {
    const sortedCollections = this.SortCollectionsByRelations(
      config,
      incomingCollections,
    );
    for (const collection of sortedCollections) {
      const { extends: _extends } = collection;
      let collectionConfig;
      const extended = config.collections.find(
        (c) => c.slug === _extends?.collection,
      );
      if (extended) {
        CollectionCatalog.RememberFields(extended.slug, extended.fields);
      }
      try {
        collectionConfig = this.TransformCollection(config, collection);
      } catch (error) {
        // One broken definition must not take the others down with it.
        MZingaLogger.Instance?.error(
          `Custom entity '${collection.slug}' isn't loaded: ${(error as Error)?.message}`,
        );
        continue;
      }
      if (_extends) {
        continue;
      }
      if (config.collections.some((c) => c.slug === collectionConfig.slug)) {
        // A duplicate slug would stop the whole instance at startup.
        MZingaLogger.Instance?.error(
          `Custom entity '${collection.slug}' isn't loaded: a collection with that slug already exists. Rename the custom entity.`,
        );
        continue;
      }
      const result = collectionSchema.validate(
        sanitizeCollection(config, collectionConfig),
        {
          abortEarly: false,
          allowUnknown: false,
          stripUnknown: false,
        },
      );
      if (result?.error) {
        MZingaLogger.Instance?.error(
          `There was a problem with collection '${
            collection.slug
          }'.\nerror: ${result.error}.\nPlease check your input\n${JSON.stringify(collection)}`,
        );
        continue;
      }
      config.collections.push(collectionConfig);
    }
  }
  GetRelationsForCollection(collection: CollectionConfigWithExtends) {
    const mapRelationFields = collection.fields
      .filter((f) => f.type === "relationship" || f.type === "upload")
      .map((f) => (f as RelationshipField).relationTo)
      .flat();
    const mapArrayFields = collection.fields
      .filter((f) => f.type === "array")
      .map((f) =>
        (f as ArrayField).fields
          .filter((f) => f.type === "relationship" || f.type === "upload")
          .map((f) => (f as RelationshipField).relationTo)
          .flat(),
      )
      .flat();
    const mapGroupFields = collection.fields
      .filter((f) => f.type === "group")
      .map((f) =>
        (f as GroupField).fields
          .filter((f) => f.type === "relationship" || f.type === "upload")
          .map((f) => (f as RelationshipField).relationTo)
          .flat(),
      )
      .flat();
    return [...mapRelationFields, ...mapArrayFields, ...mapGroupFields].flat();
  }
  traverse(
    configSlugs: string[],
    incomingCollections: CollectionConfigWithExtends[],
    graph: CollectionGraph,
  ) {
    const customEntityRelatedCollections = Object.values(graph).flat();
    const relatedSlugs = customEntityRelatedCollections.map((c) => c.slug);
    incomingCollections.forEach((c, idx) => {
      if (
        Object.values(graph)
          .flat()
          .find((g) => g.slug === c.slug)
      ) {
        incomingCollections.splice(idx, 1);
        this.traverse(configSlugs, incomingCollections, graph);
        return;
      }
      const relationForCollection = this.GetRelationsForCollection(c);
      if (!relationForCollection.length) {
        graph[CollectionGraphKeys.NoRelation].push(c);
        incomingCollections.splice(idx, 1);
        this.traverse(configSlugs, incomingCollections, graph);
        return;
      }
      if (relationForCollection.every((r) => configSlugs.includes(r))) {
        graph[CollectionGraphKeys.BaseEntity].push(c);
        incomingCollections.splice(idx, 1);
        this.traverse(configSlugs, incomingCollections, graph);
        return;
      }
      if (
        relationForCollection.every((r) =>
          [configSlugs, relatedSlugs].flat().includes(r),
        )
      ) {
        graph[CollectionGraphKeys.CustomEntity].push(c);
        incomingCollections.splice(idx, 1);
        this.traverse(configSlugs, incomingCollections, graph);
        return;
      }
    });
  }
  SortCollectionsByRelations(
    config: Config | SanitizedConfig,
    incomingCollections: CollectionConfigWithExtends[],
  ) {
    const graph = {
      [CollectionGraphKeys.NoRelation]: [],
      [CollectionGraphKeys.BaseEntity]: [],
      [CollectionGraphKeys.CustomEntity]: [],
    } as CollectionGraph;
    this.traverse(
      config.collections.map((c) => c.slug),
      [].concat(incomingCollections),
      graph,
    );
    const result = Object.values(graph).flat();
    return result;
  }
  IsEnabled(collection: CollectionConfig | undefined) {
    if (!collection) {
      return false;
    }
    return this.config.EnabledCollections[collection.slug];
  }
  IsEnabledBySlug(slug: string) {
    const collection = this.GetEnabledCollections().find(
      (c) => c.slug === slug,
    );
    if (!collection) {
      return false;
    }
    return this.IsEnabled(collection);
  }
  GetEnabledCollections() {
    return this.collections.filter((c) => {
      return this.IsEnabled(c);
    });
  }
  GetDisabledCollections() {
    return this.collections.filter((c) => {
      return !this.IsEnabled(c);
    });
  }
  GetFilteredCollections() {
    return this.GetEnabledCollections().map((c) => {
      const filteredFields = this.FilterFields(
        c.slug,
        this.FilterRelationships(c.fields),
      );
      return {
        ...c,
        fields: filteredFields,
      };
    });
  }
  /** Attaches the webhook dispatchers to every collection of the built config (built-in, custom entities and plugins). */
  AttachWebHooks(collections: CollectionConfig[]) {
    for (const collection of collections) {
      // Its beforeOperation and beforeValidate would send out the secrets.
      if (collection.slug !== PIPELINE_CREDENTIALS_SLUG) {
        this.webHooks.AttachToCollection(collection);
      }
    }
    return collections;
  }
  /**
   * Whoever only manages pipelines sees only those in the backoffice. This
   * is about the menu: what they may read stays as the access rules say.
   */
  HideFromPipelinesAdmins(collections: CollectionConfig[]) {
    const visible: string[] = [PIPELINES_SLUG, PIPELINE_CREDENTIALS_SLUG];
    for (const collection of collections) {
      if (visible.includes(collection.slug)) continue;
      const hidden = collection.admin?.hidden;
      collection.admin = {
        ...collection.admin,
        hidden: (args) =>
          IsOnlyPipelinesAdmin(args?.user) ||
          (typeof hidden === "function" ? hidden(args) : Boolean(hidden)),
      };
    }
    return collections;
  }
  /** Runs of a pipeline under /api/pipelines/:id/runs, by who may see the pipeline (KI3). */
  private AttachRunEndpoints(collection: CollectionConfig) {
    if (
      collection.slug === PIPELINES_SLUG &&
      Array.isArray(PIPELINE_RUN_ENDPOINTS)
    ) {
      collection.endpoints = [
        PIPELINE_PREVIEW_ENDPOINT,
        ...PIPELINE_RUN_ENDPOINTS,
        ...(Array.isArray(collection.endpoints) ? collection.endpoints : []),
      ];
    }
  }
  /** Adds POST /api/<slug>/change and /translation, for pipelines. */
  private AttachChangeEndpoint(collection: CollectionConfig) {
    const endpoints = Array.isArray(collection.endpoints)
      ? collection.endpoints
      : [];
    if (
      ArePipelinesEnabled(this.config.Env) &&
      !endpoints.some((e) => e.path === "/change")
    ) {
      collection.endpoints = [
        new ChangeEndpoint(collection.slug).ToEndpoint(),
        ...TranslationEndpoints(collection.slug),
        ...endpoints,
      ];
    }
  }
  /** Adds POST /api/<slug>/save-file to collections with files, for pipelines. */
  private AttachSaveFileEndpoint(collection: CollectionConfig) {
    const endpoints = Array.isArray(collection.endpoints)
      ? collection.endpoints
      : [];
    if (
      collection.upload &&
      ArePipelinesEnabled(this.config.Env) &&
      !endpoints.some((e) => e.path === "/save-file")
    ) {
      collection.endpoints = [
        new SaveFileEndpoint(collection.slug).ToEndpoint(),
        ...endpoints,
      ];
    }
  }
  /**
   * Adds POST /api/<slug>/upsert to collections that declare
   * `custom.externalIdField` (built-in, plugin or custom entity). Collections
   * without it are not changed.
   */
  AttachIngestionEndpoints(collections: CollectionConfig[]) {
    for (const collection of collections) {
      this.AttachChangeEndpoint(collection);
      this.AttachSaveFileEndpoint(collection);
      this.AttachRunEndpoints(collection);
      const settings = GetIngestionSettings(collection);
      if (!settings) {
        continue;
      }
      if ("error" in settings) {
        MZingaLogger.Instance?.error(
          `[INGESTION] '${collection.slug}' has no upsert endpoint: ${settings.error}.`,
        );
        continue;
      }
      const endpoints = Array.isArray(collection.endpoints)
        ? collection.endpoints
        : [];
      if (endpoints.some((e) => e.path === "/upsert")) {
        continue;
      }
      collection.endpoints = [
        new UpsertEndpoint(settings).ToEndpoint(),
        ...endpoints,
      ];
    }
    return collections;
  }
  FilterFields(collectionSlug: string, fields: Field[]): Field[] {
    const disableFieldsByCollection = (
      this.config.Env[
        `PAYLOAD_PUBLIC_DISABLE_FIELDS_${collectionSlug.toUpperCase()}`
      ] || ""
    ).split(",");
    return fields
      .map((f) => {
        const fieldName = (f as FieldBase).name || undefined;
        if (!fieldName) {
          return f;
        }
        return disableFieldsByCollection.indexOf(fieldName) === -1
          ? f
          : undefined;
      })
      .filter(Boolean);
  }
  FilterRelationships(fields: Field[]) {
    const disabledCollections = this.GetDisabledCollections();
    return fields.filter((f) => {
      if (f.type !== "relationship") {
        return f;
      }
      return (
        disabledCollections.find((c) => {
          if (typeof f.relationTo === "string") {
            return c.slug === f.relationTo;
          }
          return f.relationTo.indexOf(c.slug) !== -1;
        }) === undefined
      );
    });
  }
  GetAccessForPlugins(collectionWithExtends: CollectionConfigWithExtends) {
    let access = {} as any;
    if (!collectionWithExtends) {
      return access;
    }
    if (collectionWithExtends.extends.access) {
      access = this.TransformToAccess(collectionWithExtends.extends.access, {});
    }
    if (collectionWithExtends.extends.accessByRoles) {
      access = this.TransformToAccess(
        this.TransformFromRolesToAccess(
          collectionWithExtends.extends.accessByRoles,
        ),
        {},
      );
    }
    return access;
  }
  /**
   * Forms: staff write and see drafts; other logged-in users see published
   * forms; anonymous users see published, public forms whose publish date has
   * passed. Replaces the form-builder plugin defaults (anyone reads every form,
   * including drafts and private ones; any logged-in user writes).
   */
  GetDefaultFormsAccess() {
    const access = new AccessUtils();
    return {
      ...access.GetReadPublished([
        access.GetPublishDateWhere(),
        access.GetIsPrivateWhere(),
      ]),
      ...access.GetEdit(),
    };
  }
  /**
   * Form submissions: anyone can submit; only staff can read or delete them
   * (they can hold personal data); nobody can change them. Replaces the
   * plugin defaults (any logged-in user reads and deletes).
   */
  GetDefaultFormSubmissionsAccess() {
    const access = new AccessUtils();
    return {
      create: () => true,
      read: access.GetIsStaff,
      readVersions: access.GetIsStaff,
      update: () => false,
      delete: access.GetIsStaff,
    };
  }
  async GetEnabledPlugins(
    incomingCollections: CollectionConfigWithExtends[],
  ): Promise<Plugin[]> {
    const extendsForPlugins = incomingCollections.filter(
      (c) =>
        Boolean(c.extends) &&
        (Boolean(c.extends.access) || Boolean(c.extends.accessByRoles)) &&
        (c.extends.collection === Slugs.Plugins.Forms ||
          c.extends.collection === Slugs.Plugins.FormSubmissions),
    );
    const extendsForms = extendsForPlugins.find(
      (c) => c.extends.collection === Slugs.Plugins.Forms,
    );
    const extendsFormSubmissions = extendsForPlugins.find(
      (c) => c.extends.collection === Slugs.Plugins.FormSubmissions,
    );
    // Tenant extension definitions (`extends` on forms or form-submissions)
    // still override these defaults.
    const accessForms = {
      ...this.GetDefaultFormsAccess(),
      ...this.GetAccessForPlugins(extendsForms),
    };
    const accessFormSubmissions = {
      ...this.GetDefaultFormSubmissionsAccess(),
      ...this.GetAccessForPlugins(extendsFormSubmissions),
    };
    // The plugin reads its settings itself: `*_OIDC_*` variables first, the
    // `PAYLOAD_PUBLIC_ZITADEL_*` names as fallback with a warning (P2, P7).
    const oidcPlugin = OIDCStrategyPlugin({
      // What is given here wins over the variable, so nothing is given when it
      // is set: the plugin then reads it itself.
      fieldsMappings: this.config.Env?.OIDC_FIELDS_MAPPINGS?.trim()
        ? undefined
        : [
            { from: "given_name", to: "firstName" },
            { from: "family_name", to: "lastName" },
          ],
      // Bearer tokens of OIDC service accounts act as the API client linked
      // to their issuer and subject (AK5), with the client's roles.
      serviceAccounts: {
        resolve: async ({ claims, payload }) => {
          const client = await ApiClientKeys.ResolveServiceAccount(
            payload,
            claims.iss,
            claims.sub,
          );
          return client
            ? {
                ...client,
                collection: API_CLIENTS_SLUG,
                _strategy: API_CLIENT_OIDC_STRATEGY,
              }
            : null;
        },
      },
    });
    const plugins = [] as any[];
    // GET /api/openapi.json, for logged-in callers: what they can reach. Server
    // only: the admin UI bundles this file without the package (mzinga.config.ts).
    if (
      typeof window === "undefined" &&
      ServeModes.ServesHttpApi(ServeModes.Get())
    ) {
      plugins.push(openAPIPlugin({ info: { title: "Mzinga content API" } }));
    }
    plugins.push(
      formBuilder({
        beforeEmail: async (formattedEmails) => {
          for (let formatted of formattedEmails) {
            formatted = TextUtils.FormatEmailHTML(formatted);
          }
          if (process.env.DEBUG_EMAIL_SEND === "1") {
            await Promise.all(
              formattedEmails.map(async (email) => {
                const { to } = email;
                try {
                  const emailPromise = await payload.sendEmail(email);
                  MZingaLogger.Instance?.info(`Email sent to ${to}`);
                  return emailPromise;
                } catch (err) {
                  if (err?.response?.body?.errors) {
                    err.response.body.errors.forEach((error) =>
                      MZingaLogger.Instance?.error(
                        `${error.field}: ${error.message}`,
                      ),
                    );
                  } else {
                    MZingaLogger.Instance?.error(err);
                  }
                }
              }),
            );
          }
          return formattedEmails;
        },
        formOverrides: {
          slug: Slugs.Plugins.Forms,
          versions: {
            drafts: true,
          },
          access: {
            ...accessForms,
          },
          admin: {
            group: "Data",
            hidden: () => {
              return EnvUtils.GetAsBoolean(
                this.config.Env.PAYLOAD_PUBLIC_DISABLE_FORM_PLUGIN,
              );
            },
          },
          fields: [
            TagsField.Get({
              admin: {
                position: "sidebar",
              },
            }),
            SummaryField.Get({
              admin: {
                position: "sidebar",
              },
            }),
            PublishDateField.Get(),
            IsPrivateField.Get(),
            SlugField.Get(),
          ],
          endpoints: [].concat(bySlugEndpoints),
          hooks: {
            beforeChange: [].concat(
              new RichTextHooks("confirmationMessage", "children").beforeChange,
              new RichTextHooks("emails", "message").beforeChange,
            ),
          },
        },
        formSubmissionOverrides: {
          slug: Slugs.Plugins.FormSubmissions,
          access: {
            ...accessFormSubmissions,
          },
          admin: {
            group: "Data",
            hidden: () => {
              return EnvUtils.GetAsBoolean(
                this.config.Env.PAYLOAD_PUBLIC_DISABLE_FORM_PLUGIN,
              );
            },
          },
        },
      }),
    );
    plugins.push(exportCollectionsPlugin());
    const collectionsSlugs = [
      Slugs.Stories,
      Slugs.Videos,
      Slugs.MediaGalleries,
    ];
    const enabledCollections = [];

    for (const slug of collectionsSlugs) {
      if (this.IsEnabledBySlug(slug)) {
        enabledCollections.push(slug);
      }
    }
    if (enabledCollections.length) {
      plugins.push(
        seo({
          collections: enabledCollections,
          uploadsCollection: this.IsEnabledBySlug(Slugs.Media)
            ? Slugs.Media
            : "",
          generateTitle: ({ doc }) =>
            `${(doc as any).title.value} ${this.config.Meta?.TitleSuffix}`,
          generateDescription: ({ doc }) => {
            const summary = (doc as any)?.summary?.value;
            const excerpt = (doc as any)?.excerpt?.value;
            return summary || excerpt;
          },
          generateImage: ({ doc }) => (doc as any)?.thumb?.value,
        }),
      );
      if (
        this.config.Env?.REDIS_URI &&
        EnvUtils.GetAsBoolean(
          this.config.Env?.PAYLOAD_PUBLIC_ENABLE_CACHE_PLUGIN,
        )
      ) {
        plugins.push(
          cachePlugin({
            excludedCollections: [Slugs.Users, Slugs.Alerts],
          }),
        );
      }
    }
    const oidc = readSettings(this.config.Env || process.env);
    if (oidc.enabled && oidc.clientID) {
      plugins.push(oidcPlugin);
    }
    // Always: the backoffice image builds the admin panel without the tenant's
    // settings. The button reads them in the browser (window._env_) and shows
    // only where single sign-on is enabled; with oidcPlugin, it isn't added twice.
    plugins.push(OIDCLoginButtonPlugin());
    plugins.push(CloudStoragePlugin.Get(this.config.Env));
    return plugins;
  }
}
