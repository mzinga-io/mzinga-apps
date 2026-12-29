import { CollectionConfig } from "mzinga/types";
import {
  CustomEntitiesJsonEditorCell,
  CustomEntitiesJsonEditorField,
} from "../components/fields/CustomEntitiesJsonEditor";
import {
  AnnotateDefinition,
  RemovalNeedsRestart,
  RestartIfRequested,
} from "../customizations/RestartStatus";
import {
  RefuseIfReferenced,
  ValidateDefinition,
} from "../customizations/ValidateDefinition";
import CustomEntitiesListHeader from "../components/CustomEntitiesListHeader";
import { bySlugEndpoints } from "../endpoints";
import { SlugField } from "../fields";
import { AccessUtils } from "../utils";
import { Slugs } from "./Slugs";
import { HelpField, HelpInList } from "../components/HelpLink";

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
      // Then the deleted definitions, with a restore button.
      BeforeList: [CustomEntitiesListHeader],
      BeforeListTable: [HelpInList("custom-entities")],
    },
  },
  hooks: {
    beforeValidate: [
      ({ data, req, originalDoc }) =>
        ValidateDefinition(req, data, originalDoc),
    ],
    // LR3: `applyStatus` and `restartRequired` on every definition read.
    afterRead: [({ req, doc }) => AnnotateDefinition(req.payload, doc)],
    // LR3: `restart=true` on the write starts the restart when it's needed.
    afterChange: [
      ({ req, doc }) =>
        RestartIfRequested(req, doc, doc?.restartRequired === true),
    ],
    afterDelete: [
      async ({ req, doc }) => {
        doc.restartRequired = await RemovalNeedsRestart(req.payload, doc);
        return RestartIfRequested(req, doc, doc.restartRequired);
      },
    ],
    beforeDelete: [
      async ({ req, id }) => {
        const doc = await req.payload.findByID({
          collection: Slugs.CustomEntities,
          id,
          depth: 0,
          overrideAccess: true,
          req,
        });
        await RefuseIfReferenced(req, doc);
      },
    ],
  },
  versions: {
    drafts: true,
  },

  fields: [
    HelpField("custom-entities"),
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
