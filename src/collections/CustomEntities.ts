import collectionSchema from "mzinga/dist/collections/config/schema";
import { APIError } from "mzinga/errors";
import { CollectionConfig } from "mzinga/types";
import {
  CustomEntitiesJsonEditorCell,
  CustomEntitiesJsonEditorField,
} from "../components/fields/CustomEntitiesJsonEditor";
import { DefinitionReferences } from "../customizations/LiveCustomEntities";
import {
  AnnotateDefinition,
  RemovalNeedsRestart,
  RestartIfRequested,
} from "../customizations/RestartStatus";
import RestartPending from "../components/RestartPending";
import { bySlugEndpoints } from "../endpoints";
import { SlugField } from "../fields";
import { AccessUtils, ConfigUtils, SlugUtils } from "../utils";
import { CollectionCatalog } from "../utils/CollectionCatalog";
import { RolesRegistry } from "../utils/RolesRegistry";
import { Slugs } from "./Slugs";

const access = new AccessUtils();
const CustomEntities: CollectionConfig = {
  slug: Slugs.CustomEntities,
  access: {
    ...access.GetIsAdminOnly(),
  },
  admin: {
    useAsTitle: "name",
    defaultColumns: ["name", SlugField.Name, "status", "jsonDefinition"],
    group: "Configuration",
    components: {
      // LR3: definitions that wait for a restart, with the restart button.
      BeforeList: [RestartPending],
    },
  },
  hooks: {
    beforeValidate: [
      async ({ data, req }) => {
        const { payload } = req;
        const json = data?.jsonDefinition?.json;
        if (!json || typeof json !== "object" || Array.isArray(json)) {
          throw new APIError(
            'The definition is missing: send it as "jsonDefinition": { "json": { "fields": [...] } }.',
            400,
          );
        }
        const utils = new ConfigUtils(payload.config.collections);
        data.jsonDefinition.json.slug =
          data.slug || SlugUtils.Slugify(data.name);
        const slug = data.jsonDefinition.json.slug;
        if (
          !data.jsonDefinition.json.extends &&
          (CollectionCatalog.IsBuiltIn(slug) ||
            (payload.collections?.[slug] &&
              !CollectionCatalog.IsCustomEntity(slug)))
        ) {
          throw new APIError(
            `The slug "${slug}" is used by a built-in or plugin collection. Choose another name or slug.`,
            400,
          );
        }
        // Pick up roles created on other pods since the last refresh.
        await RolesRegistry.Refresh(payload);
        const unknownRoles = utils.GetUnknownRoles(data.jsonDefinition.json);
        if (unknownRoles.length) {
          throw new APIError(
            `Unknown role(s) in accessByRoles: ${unknownRoles.join(", ")}. ` +
              `Use a built-in role or create the role in Admin > Roles first.`,
            400,
          );
        }
        const transformedCollection = utils.TransformCollection(
          payload.config,
          {
            ...data.jsonDefinition.json,
          },
        );
        const { warning } = await collectionSchema.validateAsync(
          transformedCollection,
          {
            abortEarly: false,
            allowUnknown: false,
            stripUnknown: false,
            warnings: true,
          },
        );
        if (warning) {
          throw new APIError(warning.message, 400);
        }
        return data;
      },
    ],
    // LR3: `applyStatus` and `restartRequired` on every definition read.
    afterRead: [({ req, doc }) => AnnotateDefinition(req.payload, doc)],
    // LR3: `restart=true` on the write starts the restart when it's needed.
    afterChange: [
      ({ req, doc }) => RestartIfRequested(req, doc, doc?.restartRequired === true),
    ],
    afterDelete: [
      async ({ req, doc }) => {
        doc.restartRequired = await RemovalNeedsRestart(req.payload, doc);
        return RestartIfRequested(req, doc, doc.restartRequired);
      },
    ],
    // A collection can't be removed while others point to it: the definition
    // would be gone but the collection would stay until a restart.
    beforeDelete: [
      async ({ req, id }) => {
        const { payload } = req;
        const doc: any = await payload.findByID({
          collection: Slugs.CustomEntities,
          id,
          depth: 0,
          overrideAccess: true,
          req,
        });
        const slug = doc?.jsonDefinition?.json?.slug || doc?.slug;
        if (!slug || doc?.jsonDefinition?.json?.extends) {
          return;
        }
        const others = await payload.find({
          collection: Slugs.CustomEntities,
          depth: 0,
          pagination: false,
          overrideAccess: true,
          where: { id: { not_equals: id } },
          req,
        });
        const referencedBy = others.docs
          .map((other: any) => other?.jsonDefinition?.json)
          .filter((json) => json && DefinitionReferences(json).has(slug))
          .map((json) => json.slug || "(extension)");
        if (referencedBy.length) {
          throw new APIError(
            `"${slug}" is referenced by ${referencedBy.join(", ")}: remove those relationships first.`,
            400,
          );
        }
      },
    ],
  },
  versions: {
    drafts: true,
  },

  fields: [
    {
      name: "name",
      type: "text",
      required: true,
    },
    {
      name: "jsonDefinition",
      type: "json",
      label: "JSON Definition",
      admin: {
        components: {
          Field: CustomEntitiesJsonEditorField,
          Cell: CustomEntitiesJsonEditorCell,
        },
      },
    },
    SlugField.Get(),
  ],
  endpoints: [].concat(bySlugEndpoints),
};

export default CustomEntities;
