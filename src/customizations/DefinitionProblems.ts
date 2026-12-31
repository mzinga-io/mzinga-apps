import * as fieldSchemas from "mzinga/dist/fields/config/schema";
import type { Field } from "mzinga/types";
import { MoveLegacyFieldOptions } from "../utils/LegacyFieldOptions";

/** A mistake in a custom entity definition. */
export type DefinitionProblem = {
  /** Where it is in the JSON, e.g. `fields.2.fields.0.type`. */
  path: string;
  /** Names the field and says what to do. */
  message: string;
};

type AnyField = Record<string, any>;
type JoiDetail = {
  message: string;
  path: (string | number)[];
  type: string;
  context?: Record<string, any>;
};

export type FieldCheck = {
  /** Slugs a relationship can point to. */
  collections: Iterable<string>;
  /** Turns `safeAccess` and the like into config, as when it is loaded. */
  transform: (field: Field, nested?: boolean) => unknown;
  /** Where the fields are in the definition. */
  path?: string;
  /** Names the collection already has (extensions), and what to say then. */
  taken?: { names: Set<string>; collection: string };
};

export const FIELD_TYPES = [
  "text",
  "textarea",
  "richText",
  "email",
  "number",
  "checkbox",
  "date",
  "select",
  "radio",
  "relationship",
  "upload",
  "group",
  "array",
  "blocks",
  "json",
  "code",
  "point",
  "row",
  "collapsible",
  "tabs",
  "ui",
];
/** They have no name: their fields belong to the level above. */
const LAYOUT = ["row", "collapsible", "tabs"];
const WITH_FIELDS = ["group", "array", "row", "collapsible"];
const WITH_OPTIONS = ["select", "radio"];
const WITH_TARGET = ["relationship", "upload"];

/** What other tools call our types: too far from them to be found as typos. */
const OTHER_TYPE_NAMES: Record<string, string> = {
  string: "text",
  varchar: "text",
  html: "richText",
  markdown: "textarea",
  integer: "number",
  int: "number",
  float: "number",
  decimal: "number",
  boolean: "checkbox",
  bool: "checkbox",
  datetime: "date",
  timestamp: "date",
  enum: "select",
  dropdown: "select",
  reference: "relationship",
  relation: "relationship",
  file: "upload",
  image: "upload",
  media: "upload",
  object: "group",
  list: "array",
  location: "point",
};

/** Settings that hold functions in Mzinga's code, and their name in JSON. */
const FUNCTION_SETTINGS: Record<string, string | null> = {
  access: "safeAccess",
  hooks: "safeHooksBeforeChange",
  "admin.condition": "safeAdminCondition",
  filterOptions: "safeFilterOptions",
  validate: null,
};
const SAFE_SETTINGS = [
  "safeAccess",
  "safeAdminCondition",
  "safeFilterOptions",
  "safeHooksBeforeChange",
];

/** Letters to add, remove, replace or swap to get from one word to the other. */
const Distance = (a: string, b: string): number => {
  let before: number[] = [];
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) {
      next[j] = Math.min(
        row[j] + 1,
        next[j - 1] + 1,
        row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        next[j] = Math.min(next[j], before[j - 2] + 1);
      }
    }
    before = row;
    row = next;
  }
  return row[b.length];
};

/** The known word that was probably meant; undefined when none is close. */
export const Closest = (
  word: string,
  known: Iterable<string>,
): string | undefined => {
  const wanted = word.toLowerCase();
  const limit = Math.max(1, Math.floor(wanted.length / 3));
  let best: string | undefined;
  let bestDistance = limit + 1;
  for (const candidate of known) {
    const distance = Distance(wanted, candidate.toLowerCase());
    if (distance < bestDistance) {
      best = candidate;
      bestDistance = distance;
    }
  }
  return best;
};

export const DidYouMean = (word: string, known: Iterable<string>): string => {
  const closest = Closest(word, known);
  return closest ? ` Did you mean "${closest}"?` : "";
};

const IsObject = (value: unknown): value is Record<string, any> =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);

/** Setting names the schema knows next to the one at `path`. */
const Siblings = (schema: any, path: (string | number)[]): string[] => {
  let node = schema?.describe?.();
  for (const part of path.slice(0, -1)) {
    node = typeof part === "number" ? node?.items?.[0] : node?.keys?.[part];
  }
  return Object.keys(node?.keys || {});
};

/** A mistake found by core's schema, said the way ours are. */
export const DescribeDetail = (detail: JoiDetail, schema?: unknown): string => {
  const setting = detail.path.join(".");
  const last = String(detail.path[detail.path.length - 1] ?? "");
  if (detail.type === "object.unknown") {
    return `the setting "${setting}" doesn't exist.${DidYouMean(last, Siblings(schema, detail.path))}`;
  }
  if (detail.type === "any.required") {
    return `"${setting}" is missing.`;
  }
  // Core's messages can start with the name of the setting: say it once.
  const message = detail.message.replace(/^"[^"]*"\s+/, "");
  return setting ? `"${setting}" ${message}.` : `${detail.message}.`;
};

const OptionProblems = (field: AnyField): [string, string][] => {
  const { options, type } = field;
  if (!Array.isArray(options) || !options.length) {
    return [
      [
        "options",
        `a "${type}" needs "options", a list of texts or of objects with "label" and "value".`,
      ],
    ];
  }
  return options.flatMap((option, index): [string, string][] => {
    const at = `options.${index}`;
    const title = `option ${index + 1}`;
    if (typeof option === "string") {
      return option ? [] : [[at, `${title} is empty.`]];
    }
    if (!IsObject(option)) {
      return [
        [at, `${title} must be a text or an object with "label" and "value".`],
      ];
    }
    const label =
      typeof option.label === "string" && option.label
        ? `${title} ("${option.label}")`
        : title;
    const { value } = option;
    if (value === undefined || value === null) {
      return [[`${at}.value`, `${label} has no "value".`]];
    }
    if (typeof value !== "string") {
      return [
        [
          `${at}.value`,
          `the value of ${label} must be a text${IsObject(value) || Array.isArray(value) ? "" : `: write "${value}" in quotes`}.`,
        ],
      ];
    }
    if (type === "radio" && !option.label) {
      return [[`${at}.label`, `${title} ("${value}") has no "label".`]];
    }
    return [];
  });
};

const TargetProblems = (
  field: AnyField,
  collections: Set<string>,
): [string, string][] => {
  const { relationTo, type } = field;
  const isList = Array.isArray(relationTo);
  const targets: unknown[] = isList ? relationTo : [relationTo];
  if (!relationTo || !targets.length) {
    return [
      [
        "relationTo",
        type === "upload"
          ? '"relationTo" is missing: the slug of a collection of files, for example "media".'
          : '"relationTo" is missing: the slug of the collection it points to.',
      ],
    ];
  }
  if (isList && type === "upload") {
    return [["relationTo", '"relationTo" of an "upload" must be one slug.']];
  }
  return targets.flatMap((slug, index): [string, string][] => {
    const at = isList ? `relationTo.${index}` : "relationTo";
    if (typeof slug !== "string") {
      return [[at, '"relationTo" must be the slug of a collection.']];
    }
    if (collections.has(slug)) {
      return [];
    }
    const meant = DidYouMean(
      slug,
      Array.from(collections).filter((c) => !c.startsWith("payload-")),
    );
    return [
      [
        at,
        `the collection "${slug}" doesn't exist.${meant || " Create it first, or correct the slug."}`,
      ],
    ];
  });
};

/** Functions in texts that can't be read. */
const FunctionProblems = (
  field: AnyField,
  transform: FieldCheck["transform"],
): [string, string][] => {
  const parts: [string, AnyField][] = [];
  if (field.safeAccess !== undefined) {
    if (!IsObject(field.safeAccess)) {
      return [
        [
          "safeAccess",
          '"safeAccess" must be an object with "read", "create" or "update".',
        ],
      ];
    }
    for (const [key, value] of Object.entries(field.safeAccess)) {
      parts.push([`safeAccess.${key}`, { safeAccess: { [key]: value } }]);
    }
  }
  if (field.safeHooksBeforeChange !== undefined) {
    if (!Array.isArray(field.safeHooksBeforeChange)) {
      return [
        [
          "safeHooksBeforeChange",
          '"safeHooksBeforeChange" must be a list of functions, also for one: ["({ value }) => value"].',
        ],
      ];
    }
    field.safeHooksBeforeChange.forEach((value, index) =>
      parts.push([
        `safeHooksBeforeChange.${index}`,
        { safeHooksBeforeChange: [value] },
      ]),
    );
  }
  for (const key of ["safeAdminCondition", "safeFilterOptions"]) {
    if (field[key] !== undefined) {
      parts.push([key, { [key]: field[key] }]);
    }
  }
  return parts.flatMap(([path, part]): [string, string][] => {
    try {
      transform(part as Field, true);
      return [];
    } catch (error) {
      return [
        [
          path,
          `the function in "${path}" can't be read: ${(error as Error)?.message}.`,
        ],
      ];
    }
  });
};

/** Everything core's own schema says about the settings of one field. */
const SettingProblems = (
  field: AnyField,
  isTop: boolean,
  inBlock: boolean,
  transform: FieldCheck["transform"],
): [string, string][] => {
  // The fields inside have their own check.
  const alone: AnyField = { ...field };
  if (Array.isArray(alone.fields)) alone.fields = [];
  for (const key of ["tabs", "blocks"]) {
    if (Array.isArray(alone[key])) {
      alone[key] = alone[key].filter(IsObject).map((part: AnyField) => ({
        // A tab without a label gets one from its name.
        ...(key === "tabs" && part.name ? { label: String(part.name) } : {}),
        ...part,
        fields: [],
      }));
    }
  }
  const problems: [string, string][] = [];
  if (inBlock) {
    for (const key of [...SAFE_SETTINGS, "readValueFromField"]) {
      if (key in alone) {
        problems.push([key, `"${key}" doesn't work inside "blocks".`]);
        delete alone[key];
      }
    }
  }
  for (const [path, name] of Object.entries(FUNCTION_SETTINGS)) {
    const [key, inner] = path.split(".");
    const holder = inner ? alone[key] : alone;
    const value = holder?.[inner || key];
    // `filterOptions` can also be a query, which is JSON.
    if (value === undefined || (path === "filterOptions" && IsObject(value))) {
      continue;
    }
    problems.push([
      path,
      name && !inBlock
        ? `"${path}" can't be used in a definition: use "${name}".`
        : `"${path}" can't be used in a definition.`,
    ]);
    if (inner) {
      alone[key] = { ...holder };
      delete alone[key][inner];
    } else {
      delete alone[key];
    }
  }
  if (field.type === "relationship" && alone.defaultValue !== undefined) {
    problems.push([
      "defaultValue",
      'a "relationship" can\'t have a "defaultValue".',
    ]);
    delete alone.defaultValue;
  }
  const functions = FunctionProblems(alone, transform);
  problems.push(...functions);
  if (functions.length) {
    return problems;
  }
  let ready: unknown;
  try {
    ready = inBlock ? alone : transform(alone as Field, !isTop);
  } catch (error) {
    return [
      ...problems,
      ["", `it can't be read: ${(error as Error)?.message}.`],
    ];
  }
  const check = (schema: any) =>
    (schema.validate(ready, { abortEarly: false }).error?.details || []).map(
      (detail: JoiDetail) =>
        [detail.path.join("."), DescribeDetail(detail, schema)] as [
          string,
          string,
        ],
    );
  const schemas = fieldSchemas as unknown as Record<string, any>;
  problems.push(...check(schemas[field.type]));
  if (isTop && field.name === "id") {
    problems.push(...check(schemas.idField));
  }
  return problems;
};

/** Names of the values a list of fields stores at its own level. */
export const DataNames = (fields: unknown): string[] =>
  (Array.isArray(fields) ? fields : []).filter(IsObject).flatMap((field) => {
    if (field.type === "tabs") {
      return (Array.isArray(field.tabs) ? field.tabs : [])
        .filter(IsObject)
        .flatMap((tab: AnyField) =>
          tab.name ? [tab.name] : DataNames(tab.fields),
        );
    }
    if (LAYOUT.includes(field.type)) {
      return DataNames(field.fields);
    }
    return field.name && field.type !== "ui" ? [field.name] : [];
  });

/**
 * Every mistake in a list of fields, also inside groups, arrays, blocks and
 * tabs. The rules are those of the core, which applies them only when it
 * loads the collection: too late for whoever saved it.
 */
export const FindFieldProblems = (
  fields: unknown,
  { collections, transform, path = "fields", taken }: FieldCheck,
): DefinitionProblem[] => {
  const known = new Set(collections);
  const problems: DefinitionProblem[] = [];

  const walk = (
    list: unknown[],
    at: string,
    /** Where the values are, e.g. `address` or `content.quote`. */
    parent: string,
    names: Set<string>,
    isTop: boolean,
    inBlock: boolean,
  ) => {
    const useName = (name: string, where: string, subject: string) => {
      if (isTop && taken?.names.has(name)) {
        problems.push({
          path: where,
          message: `${subject}: "${taken.collection}" already has a field with this name. Choose another one, or hide the existing field with "hiddenFields".`,
        });
      } else if (names.has(name)) {
        problems.push({
          path: where,
          message: `${subject}: the name is used twice${parent ? ` in "${parent}"` : ""}. Rename one of the two fields.`,
        });
      }
      // Every row has an id of its own: the core allows it to be defined, too.
      if (name !== "id" && name !== "blockName") {
        names.add(name);
      }
    };
    const inner = (value: unknown, where: string, subject: string) => {
      if (Array.isArray(value)) {
        return value;
      }
      problems.push({
        path: where,
        message: `${subject}: "fields" is missing, the list of the fields inside it.`,
      });
      return [];
    };

    list.forEach((raw, index) => {
      const here = `${at}.${index}`;
      const inParent = parent ? ` in "${parent}"` : "";
      if (!IsObject(raw)) {
        problems.push({
          path: here,
          message: `Field ${index + 1}${inParent}: it must be an object with "name" and "type".`,
        });
        return;
      }
      const field: AnyField = raw;
      const { name, type } = field;
      const hasName = typeof name === "string" && name !== "";
      const own = hasName ? `${parent ? `${parent}.` : ""}${name}` : parent;
      const subject = hasName
        ? `Field "${own}"`
        : `Field ${index + 1}${inParent}`;
      const add = (setting: string, message: string) =>
        problems.push({
          path: setting ? `${here}.${setting}` : here,
          message: `${subject}: ${message}`,
        });

      const isKnownType = FIELD_TYPES.includes(type);
      if (!type) {
        add("type", '"type" is missing, for example "text".');
      } else if (typeof type !== "string") {
        add("type", '"type" must be a text, for example "text".');
      } else if (!isKnownType) {
        const other = OTHER_TYPE_NAMES[type.toLowerCase()];
        add(
          "type",
          `the type "${type}" doesn't exist.${other ? ` Did you mean "${other}"?` : DidYouMean(type, FIELD_TYPES)}`,
        );
      }

      const reported = new Set<string>();
      const report = (found: [string, string][]) =>
        found.forEach(([setting, message]) => {
          reported.add(setting.split(".")[0]);
          add(setting, message);
        });
      const isLayout = LAYOUT.includes(type);
      if (isLayout && name !== undefined) {
        report([["name", `a "${type}" has no "name".`]]);
      } else if (!isLayout && !hasName) {
        report([
          [
            "name",
            name === undefined || name === null || name === ""
              ? '"name" is missing.'
              : '"name" must be a text.',
          ],
        ]);
      } else if (!isLayout && name.includes(".")) {
        report([["name", "the name can't have a dot."]]);
      }
      if (hasName && !isLayout && type !== "ui") {
        useName(name, `${here}.name`, subject);
      }
      if (WITH_OPTIONS.includes(type)) {
        report(OptionProblems(field));
      }
      if (WITH_TARGET.includes(type)) {
        report(TargetProblems(field, known));
      }

      if (WITH_FIELDS.includes(type)) {
        const isGroup = !isLayout;
        walk(
          inner(field.fields, `${here}.fields`, subject),
          `${here}.fields`,
          isGroup ? own : parent,
          isGroup ? new Set() : names,
          isTop && !isGroup,
          inBlock,
        );
        reported.add("fields");
      }
      if (type === "tabs" || type === "blocks") {
        const parts = field[type];
        const isTabs = type === "tabs";
        if (!Array.isArray(parts)) {
          report([[type, `"${type}" is missing, the list of the ${type}.`]]);
        } else {
          const slugs = new Set<string>();
          parts.forEach((part, partIndex) => {
            const partAt = `${here}.${type}.${partIndex}`;
            const kind = isTabs ? "tab" : "block";
            if (!IsObject(part)) {
              report([
                [
                  `${type}.${partIndex}`,
                  `${kind} ${partIndex + 1} must be an object with "fields".`,
                ],
              ]);
              return;
            }
            const partName = isTabs ? part.name : part.slug;
            const isNamed = typeof partName === "string" && partName !== "";
            const base = isTabs ? parent : own;
            const partPath = isNamed
              ? `${base ? `${base}.` : ""}${partName}`
              : base;
            const partSubject = isNamed
              ? `${isTabs ? "Tab" : "Block"} "${partPath}"`
              : `${subject}, ${kind} ${partIndex + 1}`;
            if (isTabs && isNamed) {
              useName(partName, `${partAt}.name`, partSubject);
            }
            if (!isTabs && isNamed) {
              if (slugs.has(partName)) {
                problems.push({
                  path: `${partAt}.slug`,
                  message: `${partSubject}: the slug is used twice in "${own}". Rename one of the two blocks.`,
                });
              }
              slugs.add(partName);
            }
            const isLevel = !isTabs || isNamed;
            walk(
              inner(part.fields, `${partAt}.fields`, partSubject),
              `${partAt}.fields`,
              partPath,
              isLevel ? new Set() : names,
              isTop && !isLevel,
              inBlock || !isTabs,
            );
          });
        }
      }

      if (isKnownType) {
        SettingProblems(field, isTop, inBlock, transform)
          .filter(([setting]) => !reported.has(setting.split(".")[0]))
          .forEach(([setting, message]) => add(setting, message));
      }
    });
  };

  walk(
    MoveLegacyFieldOptions(Array.isArray(fields) ? fields : []),
    path,
    "",
    new Set(),
    true,
    false,
  );
  return problems;
};
