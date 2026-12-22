// No server-only imports: the customEntities collection (also bundled for the
// admin UI) uses this module through the audit hooks.

/**
 * What changed between two versions of a custom entity definition, as shown
 * in the audit log and by the management API's dry run.
 */
export type DefinitionChange = {
  /**
   * Field path (`address.city`, `content[hero].title`), or `$` and the name
   * of a setting (`$auth`). Fields of an extension start with `extends:`.
   */
  path: string;
  change: "added" | "removed" | "changed";
  /** Settings that differ, for a changed field. */
  settings?: string[];
  /** The change drops stored values, or makes them invalid or unreachable. */
  destructive: boolean;
  reason?: string;
};

/** A destructive change with what is needed to count the documents it affects. */
export type FieldImpact = DefinitionChange & {
  /** Collection that holds the documents. */
  collection?: string;
  /** MongoDB path of the values, or of the closest container that has a fixed path. */
  dataPath?: string;
  /** Stored values that become invalid; every stored value when missing. */
  values?: unknown[];
};

type Json = Record<string, any>;

type FlatField = {
  field: Json;
  dataPath: string;
  /** `dataPath` is the field itself, not a container around it. */
  exact: boolean;
};

const LAYOUT = new Set(["row", "collapsible", "tabs", "ui"]);
/** Compared through the nested fields. */
const CONTAINER_KEYS = new Set(["fields", "tabs", "blocks", "name"]);
/** Never changes what is stored. */
const PRESENTATION = new Set(["admin", "label", "labels"]);

const Stable = (value: any): any =>
  Array.isArray(value)
    ? value.map(Stable)
    : value && typeof value === "object"
      ? Object.fromEntries(
          Object.keys(value)
            .sort()
            .filter((k) => value[k] !== undefined)
            .map((k) => [k, Stable(value[k])]),
        )
      : value;
const Same = (a: unknown, b: unknown) =>
  JSON.stringify(Stable(a)) === JSON.stringify(Stable(b));

const Flatten = (
  fields: Json[] | undefined,
  prefix: string,
  data: { path: string; exact: boolean },
  into: Map<string, FlatField>,
): Map<string, FlatField> => {
  for (const field of Array.isArray(fields) ? fields : []) {
    if (!field || typeof field !== "object") {
      continue;
    }
    const isLayout = LAYOUT.has(field.type);
    const named = field.name && !isLayout;
    const path = named ? `${prefix}${field.name}` : prefix;
    const own = named
      ? {
          path: data.exact
            ? data.path
              ? `${data.path}.${field.name}`
              : String(field.name)
            : data.path,
          exact: data.exact,
        }
      : data;
    if (named) {
      into.set(path, { field, dataPath: own.path, exact: own.exact });
    }
    // Localized values are stored one level down (`title.en`): what is inside
    // has no fixed path.
    const inner =
      named && field.localized ? { path: own.path, exact: false } : own;
    if (field.type === "tabs") {
      for (const tab of Array.isArray(field.tabs) ? field.tabs : []) {
        Flatten(
          tab?.name
            ? [{ ...tab, type: "group" }]
            : (tab?.fields as Json[]) || [],
          prefix,
          data,
          into,
        );
      }
      continue;
    }
    if (field.type === "blocks") {
      for (const block of Array.isArray(field.blocks) ? field.blocks : []) {
        const blockPath = `${path}[${block?.slug}]`;
        into.set(blockPath, {
          field: { type: "block" },
          dataPath: own.path,
          exact: false,
        });
        Flatten(
          block?.fields,
          `${blockPath}.`,
          { path: own.path, exact: false },
          into,
        );
      }
      continue;
    }
    if (Array.isArray(field.fields)) {
      Flatten(field.fields, named ? `${path}.` : prefix, inner, into);
    }
  }
  return into;
};

const OptionValues = (field: Json): unknown[] =>
  (Array.isArray(field.options) ? field.options : []).map((o: any) =>
    o && typeof o === "object" ? o.value : o,
  );
const Targets = (field: Json): string[] =>
  [].concat(field.relationTo || []) as string[];

/** Stored the same way: changing between them keeps the values. */
const TEXT_TYPES = new Set(["text", "textarea", "email", "code"]);

type Loss = { reason: string; values?: unknown[] };

/** Why a change to a field loses or invalidates stored values, if it does. */
const LossOf = (before: Json, after: Json): Loss | null => {
  if (
    before.type !== after.type &&
    !(TEXT_TYPES.has(before.type) && TEXT_TYPES.has(after.type))
  ) {
    return { reason: `type changes from ${before.type} to ${after.type}` };
  }
  if (Boolean(before.localized) !== Boolean(after.localized)) {
    return { reason: `localized changes to ${Boolean(after.localized)}` };
  }
  if (Boolean(before.hasMany) !== Boolean(after.hasMany)) {
    return { reason: `hasMany changes to ${Boolean(after.hasMany)}` };
  }
  if (before.type === "select" || before.type === "radio") {
    const kept = new Set(OptionValues(after));
    const values = OptionValues(before).filter((v) => !kept.has(v));
    if (values.length) {
      return { reason: `options removed: ${values.join(", ")}`, values };
    }
  }
  if (before.relationTo) {
    if (Array.isArray(before.relationTo) !== Array.isArray(after.relationTo)) {
      return { reason: "relationTo changes between one and many collections" };
    }
    const kept = new Set(Targets(after));
    const gone = Targets(before).filter((slug) => !kept.has(slug));
    if (gone.length) {
      return { reason: `related collections removed: ${gone.join(", ")}` };
    }
  }
  return null;
};

const CompareFields = (
  before: Json[] | undefined,
  after: Json[] | undefined,
  prefix: string,
  collection: string | undefined,
): FieldImpact[] => {
  const root = { path: "", exact: true };
  const old = Flatten(before, "", root, new Map());
  const now = Flatten(after, "", root, new Map());
  const changes: FieldImpact[] = [];
  const removed = new Set<string>();
  old.forEach(({ field, dataPath, exact }, path) => {
    const next = now.get(path);
    if (!next) {
      // A removed container already covers what was inside it.
      const covered = Array.from(removed).some(
        (parent) =>
          path.startsWith(`${parent}.`) || path.startsWith(`${parent}[`),
      );
      removed.add(path);
      if (!covered) {
        changes.push({
          path: `${prefix}${path}`,
          change: "removed",
          destructive: true,
          reason: "field removed",
          collection,
          dataPath,
        });
      }
      return;
    }
    const settings = Array.from(
      new Set([...Object.keys(field), ...Object.keys(next.field)]),
    )
      .filter((k) => !CONTAINER_KEYS.has(k))
      .filter((k) => !Same(field[k], next.field[k]))
      .sort();
    if (!settings.length) {
      return;
    }
    const loss = settings.every((k) => PRESENTATION.has(k))
      ? null
      : LossOf(field, next.field);
    changes.push({
      path: `${prefix}${path}`,
      change: "changed",
      settings,
      destructive: Boolean(loss),
      ...(loss
        ? {
            reason: loss.reason,
            collection,
            dataPath,
            // Values under a container without a fixed path can't be matched.
            ...(loss.values && exact && !field.localized
              ? { values: loss.values }
              : {}),
          }
        : {}),
    });
  });
  now.forEach((_, path) => {
    if (!old.has(path)) {
      changes.push({
        path: `${prefix}${path}`,
        change: "added",
        destructive: false,
      });
    }
  });
  return changes;
};

const SETTINGS_IGNORED = new Set(["fields", "slug", "extends", "collection"]);

const CompareSettings = (
  before: Json,
  after: Json,
  prefix: string,
): FieldImpact[] =>
  Array.from(new Set([...Object.keys(before), ...Object.keys(after)]))
    .filter((k) => !SETTINGS_IGNORED.has(k) && !Same(before[k], after[k]))
    .map((k): FieldImpact => {
      const change =
        before[k] === undefined
          ? "added"
          : after[k] === undefined
            ? "removed"
            : "changed";
      const turnedOff =
        (k === "auth" || k === "upload" || k === "versions") &&
        Boolean(before[k]) &&
        !after[k];
      return {
        path: `${prefix}$${k}`,
        change,
        destructive: turnedOff,
        ...(turnedOff ? { reason: `${k} is turned off` } : {}),
      };
    });

/** Changes with the data needed to count affected documents. */
export const DefinitionImpacts = (
  before: Json | undefined | null,
  after: Json | undefined | null,
): FieldImpact[] => {
  const old = before || {};
  const now = after || {};
  const slug = old.slug || now.slug;
  const impacts = [
    ...CompareSettings(old, now, "").map((i) =>
      i.destructive ? { ...i, collection: slug } : i,
    ),
    ...CompareFields(old.fields, now.fields, "", slug),
  ];
  if (old.extends || now.extends) {
    const from = old.extends || {};
    const to = now.extends || {};
    if (old.extends && now.extends && from.collection !== to.collection) {
      impacts.push({
        path: "$extends",
        change: "changed",
        destructive: true,
        reason: "extends another collection",
        collection: from.collection,
      });
    }
    impacts.push(
      ...CompareSettings(from, to, "extends:"),
      ...CompareFields(from.fields, to.fields, "extends:", from.collection),
    );
  }
  return impacts.sort((a, b) => a.path.localeCompare(b.path));
};

export const PublicChange = ({
  path,
  change,
  settings,
  destructive,
  reason,
}: FieldImpact): DefinitionChange => ({
  path,
  change,
  ...(settings ? { settings } : {}),
  destructive,
  ...(reason ? { reason } : {}),
});

export const DefinitionChanges = (
  before: Json | undefined | null,
  after: Json | undefined | null,
): DefinitionChange[] => DefinitionImpacts(before, after).map(PublicChange);
