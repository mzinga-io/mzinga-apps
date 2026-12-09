/** A field that stores data, with its dotted path from the collection root. */
export type NamedField = {
  path: string;
  label: string;
  field: any;
};

const labelOf = (field: any, fallback: string): string => {
  const { label } = field || {};
  if (typeof label === "string" && label) {
    return label;
  }
  if (label && typeof label === "object") {
    const first = label.en || Object.values(label)[0];
    if (typeof first === "string" && first) {
      return first;
    }
  }
  return fallback;
};

/**
 * Field paths as the permissions matrix and access rules name them: named
 * fields joined with dots. Groups, arrays and named tabs add a segment;
 * rows, collapsibles and unnamed tabs don't. Fields inside blocks are
 * `<blocks field>.<block slug>.<field>`. Fields marked `hidden` (never sent
 * by the API) and `ui` fields (no data) are left out.
 */
export const FieldPaths = {
  List(fields: any[] = [], prefix = ""): NamedField[] {
    const result: NamedField[] = [];
    for (const field of fields || []) {
      if (!field) {
        continue;
      }
      if (field.type === "tabs") {
        for (const tab of field.tabs || []) {
          const tabPrefix = tab?.name ? `${prefix}${tab.name}.` : prefix;
          result.push(...FieldPaths.List(tab?.fields, tabPrefix));
        }
        continue;
      }
      if (!field.name) {
        if (Array.isArray(field.fields)) {
          result.push(...FieldPaths.List(field.fields, prefix));
        }
        continue;
      }
      if (field.type === "ui" || field.hidden === true) {
        continue;
      }
      const path = `${prefix}${field.name}`;
      result.push({ path, label: labelOf(field, field.name), field });
      if (Array.isArray(field.fields)) {
        result.push(...FieldPaths.List(field.fields, `${path}.`));
      }
      if (field.type === "blocks") {
        for (const block of field.blocks || []) {
          result.push(
            ...FieldPaths.List(block?.fields, `${path}.${block?.slug}.`),
          );
        }
      }
    }
    return result;
  },

  Find(fields: any[] = [], path: string): NamedField | undefined {
    return FieldPaths.List(fields).find((f) => f.path === path);
  },
};
