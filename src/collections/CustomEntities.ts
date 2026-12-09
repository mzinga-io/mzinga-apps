import collectionSchema from "mzinga/dist/collections/config/schema";
import { APIError } from "mzinga/errors";
import { CollectionConfig } from "mzinga/types";
import {
  CustomEntitiesJsonEditorCell,
  CustomEntitiesJsonEditorField,
} from "../components/fields/CustomEntitiesJsonEditor";
import { bySlugEndpoints } from "../endpoints";
import { SlugField } from "../fields";
import { AccessUtils, ConfigUtils, SlugUtils } from "../utils";
import { CollectionCatalog } from "../utils/CollectionCatalog";
import { FSUtils } from "../utils/FSUtils";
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
  },
  hooks: {
    beforeValidate: [
      async ({ data, req }) => {
        const { payload } = req;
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
          throw warning.message;
        }
        return data;
      },
    ],
    afterChange: [
      ({ doc }) => {
        const fsUtils = new FSUtils();
        fsUtils.SaveToFolder(
          "drops",
          `${doc.slug}.js`,
          `module.exports = ${JSON.stringify(
            doc.jsonDefinition.json,
            null,
            2,
          )};`,
        );
      },
    ],
    afterDelete: [
      ({ doc }) => {
        const fsUtils = new FSUtils();
        fsUtils.DeleteFromFolder("drops", `${doc.slug}.js`);
        fsUtils.DeleteFromFolder("definitions", `${doc.slug}.js`);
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
