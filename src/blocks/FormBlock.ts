import { Block } from "mzinga/types";
import { Slugs } from "../collections/Slugs";
import richText from "../fields/richText";

export const FormBlock: Block = {
  slug: Slugs.Blocks.EmbeddedForm,
  fields: [
    richText({ localized: true }),
    {
      name: "form",
      type: "relationship",
      relationTo: "forms",
      required: true,
    },
  ],
};
