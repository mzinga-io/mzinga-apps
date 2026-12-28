import type { Field } from "mzinga/types";

/** Rows, collapsibles and tabs without a name: their fields are next to the others. */
const isLayout = (field: any): boolean =>
  !field.name && Array.isArray(field.fields);

/** The fields at one level of the data, wherever the form shows them. Tabs with a name are groups. */
export const FieldsIn = (fields: Field[] = []): any[] =>
  fields.flatMap((field: any) =>
    field.type === "tabs"
      ? (field.tabs || []).flatMap((tab: any) =>
          tab.name ? [{ ...tab, type: "group" }] : FieldsIn(tab.fields),
        )
      : isLayout(field)
        ? FieldsIn(field.fields)
        : [field],
  );
