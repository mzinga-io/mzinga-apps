import { Field, FieldHook } from "mzinga/types";
import { SlugUtils } from "../utils/SlugUtils";

export const slugifyHook: FieldHook = ({ data, value, originalDoc }) => {
  let currentValue = value;
  if (data) {
    currentValue = value === data.id || value === data._id ? "" : value;
  }
  if (originalDoc) {
    currentValue = value === originalDoc._id ? "" : value;
  }
  return SlugUtils.Slugify(
    currentValue || data.name || data.title || data.alt || data.id || data._id,
  );
};
/**
 * A change that doesn't send the slug keeps it. Without this, a change of
 * the title through the API, for example its translation, would move the page
 * to another address. Clearing the field still makes a new slug.
 */
export const keepSlugHook: FieldHook = ({ operation, originalDoc, value }) =>
  operation === "update" && value === undefined && originalDoc?.slug
    ? originalDoc.slug
    : value;
export const SlugField = {
  Name: "slug",
  Get(): Field {
    return {
      name: SlugField.Name,
      type: "text",
      index: true,
      admin: {
        position: "sidebar",
      },
      hooks: {
        beforeValidate: [keepSlugHook, slugifyHook],
        afterRead: [slugifyHook],
      },
    };
  },
};
