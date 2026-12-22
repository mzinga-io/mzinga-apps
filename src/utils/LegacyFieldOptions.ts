/**
 * Field options that Mzinga 0.x accepted at the top level of a field and that
 * core 2.0 only accepts under `admin`. A custom entity definition written for
 * 0.x keeps loading: the option is moved, and an `admin` value already set wins.
 */
const ADMIN_ONLY_OPTIONS: Record<string, string[]> = {
  relationship: ["allowCreate"],
  upload: ["allowCreate"],
};

const NESTED_FIELD_KEYS = ["fields"];

export const MoveLegacyFieldOptions = <T>(fields: T[] | undefined): T[] => {
  if (!Array.isArray(fields)) {
    return fields as unknown as T[];
  }
  return fields.map((field) => {
    if (!field || typeof field !== "object") {
      return field;
    }
    const result: any = { ...(field as any) };
    for (const option of ADMIN_ONLY_OPTIONS[result.type] || []) {
      if (!(option in result)) {
        continue;
      }
      const admin = { ...(result.admin || {}) };
      if (!(option in admin)) {
        admin[option] = result[option];
      }
      result.admin = admin;
      delete result[option];
    }
    for (const key of NESTED_FIELD_KEYS) {
      if (Array.isArray(result[key])) {
        result[key] = MoveLegacyFieldOptions(result[key]);
      }
    }
    if (Array.isArray(result.tabs)) {
      result.tabs = result.tabs.map((tab: any) =>
        tab && Array.isArray(tab.fields)
          ? { ...tab, fields: MoveLegacyFieldOptions(tab.fields) }
          : tab,
      );
    }
    if (Array.isArray(result.blocks)) {
      result.blocks = result.blocks.map((block: any) =>
        block && Array.isArray(block.fields)
          ? { ...block, fields: MoveLegacyFieldOptions(block.fields) }
          : block,
      );
    }
    return result as T;
  });
};
