import { afterEach, describe, expect, it, jest } from "@jest/globals";
import collectionSchema from "mzinga/dist/collections/config/schema";
import sanitizeCollection from "mzinga/dist/collections/config/sanitize";
import { validateCollection } from "mzinga/dist/config/validate";
import AccessRules from "../../../src/collections/AccessRules";
import AuditLog from "../../../src/collections/Admin/AuditLog";
import DBIndexes from "../../../src/collections/Admin/DBIndexes";
import EventSubscriptions from "../../../src/collections/Admin/EventSubscriptions";
import ApiClients from "../../../src/collections/ApiClients";
import CustomEntities from "../../../src/collections/CustomEntities";
import PipelineCredentials from "../../../src/collections/PipelineCredentials";
import Pipelines, { CheckDefinition } from "../../../src/collections/Pipelines";
import Roles from "../../../src/collections/Roles";
import ScheduledTasks from "../../../src/collections/ScheduledTasks/ScheduledTasks";
import Users from "../../../src/collections/Users";
import { ToCollectionConfig } from "../../../src/customizations/DefinitionConfig";
import { NeedsRestart } from "../../../src/customizations/LiveCustomEntities";
import { HelpHtml, Inline } from "../../../src/help/HelpHtml";
import { HELP_PAGES } from "../../../src/help/HelpPages";
import { HELP_TITLES, HelpPath } from "../../../src/help/HelpPaths";
import {
  ACCESS_RULE_SAMPLES,
  SCHEDULE_SAMPLES,
} from "../../../src/help/pages/Administration";
import {
  DEFINITION_SAMPLES,
  EXTENSION_SAMPLE,
  FIELD_TYPES,
} from "../../../src/help/pages/CustomEntities";
import {
  FORM_CHOICES,
  FORM_LABELS,
  OTHER_CREDENTIALS,
  TOOL_GUIDES,
} from "../../../src/help/pages/PipelineCredentials";
import { FindDefinitionProblems } from "../../../src/customizations/ValidateDefinition";
import { PIPELINE_SAMPLES } from "../../../src/help/pages/Pipelines";
import {
  CONNECTORS,
  FindValueProblems,
} from "../../../src/pipelines/connectors";
import {
  CredentialMismatch,
  CredentialUses,
  TakeSecrets,
} from "../../../src/pipelines/CredentialModel";
import { GenerateFlow } from "../../../src/pipelines/FlowGenerator";
import {
  FILTERS,
  WRONG_FILTERS,
} from "../../../src/help/pages/AccessRuleFilters";
import { FindFilterProblem } from "../../../src/utils/AccessRules";
import { ValidateSchedule } from "../../../src/scheduler/CronSchedule";
import { ConfigUtils } from "../../../src/utils";

const copy = (value: unknown) => JSON.parse(JSON.stringify(value));
const config = (): any => ({
  collections: [
    Users,
    { slug: "media", fields: [] },
    { slug: "suppliers", fields: [] },
    {
      slug: "tags",
      fields: [
        { name: "name", type: "text" },
        { name: "description", type: "text" },
      ],
    },
  ],
  localization: { locales: ["en", "it"], defaultLocale: "en" },
  editor: { validate: () => true },
});
const transform = (current: any, definition: any) =>
  new ConfigUtils([], { Env: {} } as any).TransformCollection(
    current,
    definition,
  );
/** What saving a definition checks. */
const saveError = (definition: any): string | undefined =>
  collectionSchema.validate(
    transform(config(), { ...copy(definition), slug: "sample" }),
    { abortEarly: false, allowUnknown: false },
  ).error?.message;
/** What loading it checks, with the fields. */
const load = (definition: any) => {
  const current = config();
  const collection: any = sanitizeCollection(
    current,
    transform(
      current,
      copy(ToCollectionConfig(copy(definition), "sample")),
    ) as any,
  );
  return { collection, errors: validateCollection(collection) };
};

describe("help pages", () => {
  afterEach(() => jest.restoreAllMocks());

  it("has one page for each title", () => {
    // JSONata has a page of its own kind.
    expect(
      [...HELP_PAGES.map(({ id }) => id as string), "jsonata"].sort(),
    ).toEqual(Object.keys(HELP_TITLES).sort());
  });

  it.each(HELP_PAGES.map((page) => [page.id, page] as const))(
    "%s: links lead somewhere and no mark is left",
    (_id, page) => {
      const html = HelpHtml(page);
      expect(html.match(/<strong>/g)?.length).toBe(
        html.match(/<\/strong>/g)?.length,
      );
      const ids = Array.from(html.matchAll(/ id="([^"]+)"/g), ([, id]) => id);
      expect(new Set(ids).size).toBe(ids.length);
      for (const [, id] of html.matchAll(/href="#([^"]+)"/g)) {
        expect(ids).toContain(id);
      }
      const pages = Object.keys(HELP_TITLES).map((id) => HelpPath(id as any));
      for (const [, path] of html.matchAll(/href="(\/[^"]+)"/g)) {
        expect(pages).toContain(path);
      }
      expect(html).not.toMatch(/<script|undefined|\[object/);
      const prose = html.replace(/<(pre|code|style)[\s\S]*?<\/\1>/g, "");
      expect(prose).not.toMatch(/`|\*\*|\]\(/);
      page.parts.forEach(({ table }) =>
        table?.rows.forEach((row) =>
          expect(row).toHaveLength(table.head.length),
        ),
      );
    },
  );

  it("shows texts as they are", () => {
    expect(Inline("**Not in `a`**, b")).toBe(
      "<strong>Not in <code>a</code></strong>, b",
    );
    expect(Inline('**A < B:** `{ "a": "**" }`')).toBe(
      "<strong>A &lt; B:</strong> <code>{ &quot;a&quot;: &quot;**&quot; }</code>",
    );
  });

  it.each(
    [
      AccessRules,
      ApiClients,
      AuditLog,
      CustomEntities,
      DBIndexes,
      EventSubscriptions,
      Roles,
      ScheduledTasks,
      Users,
      Pipelines,
      PipelineCredentials,
    ].map((collection) => [collection.slug, collection] as const),
  )("%s has the link in the list and in the form", (_slug, collection) => {
    expect(
      collection.admin.components.BeforeListTable.length,
    ).toBeGreaterThanOrEqual(1);
    expect(collection.fields[0]).toMatchObject({ name: "help", type: "ui" });
  });
});

describe("samples in the help", () => {
  it.each(Object.entries(DEFINITION_SAMPLES))(
    "definition %s can be saved and loaded",
    (name, definition) => {
      expect(saveError(definition)).toBeUndefined();
      expect(load(definition).errors).toEqual([]);
      expect(NeedsRestart(copy(definition))).toBe(name === "documents");
    },
  );

  it.each(FIELD_TYPES)("field %s can be loaded", (type, _h, _s, field) => {
    expect(field.type).toBe(type);
    expect(load({ fields: [field] }).errors).toEqual([]);
  });

  it("the functions do what the page says", () => {
    const { collection } = load(DEFINITION_SAMPLES.functions);
    const field = (name: string) =>
      collection.fields.find((f: any) => f.name === name);
    const as = (...roles: string[]) => ({ req: { user: { id: "u1", roles } } });
    expect(collection.access.read(as("admin"))).toBe(true);
    expect(collection.access.read(as("public"))).toEqual({
      owner: { equals: "u1" },
    });
    // Not set: only roles that edit content.
    expect(collection.access.delete(as("public"))).toBe(false);
    expect(field("vatNumber").admin.condition({ isCompany: true })).toBe(true);
    expect(field("vatNumber").admin.condition({})).toBe(false);
    expect(field("internalNotes").access.read(as("public"))).toBe(false);
    expect(field("code").hooks.beforeChange[0]({ value: " a1 " })).toBe("A1");
    expect(field("parent").filterOptions({ data: { title: "x" } })).toEqual({
      name: { not_equals: "x" },
    });
    expect(
      field("city").hooks.beforeChange[0]({
        data: { address: { city: "Rome" } },
      }),
    ).toBe("Rome");
    expect(
      field("owner").hooks.beforeChange[0]({ ...as(), operation: "create" }),
    ).toBe("u1");
  });

  it("the extension changes its collection and needs a restart", () => {
    expect(NeedsRestart(copy(EXTENSION_SAMPLE))).toBe(true);
    const current = config();
    transform(current, copy(ToCollectionConfig(copy(EXTENSION_SAMPLE), "x")));
    const tags = current.collections.find((c: any) => c.slug === "tags");
    expect(tags.fields.map((f: any) => f.name)).toEqual(["name", "color"]);
    expect(tags.labels.plural).toBe("Topics");
    expect(tags.admin.hidden({ user: { roles: ["editor"] } })).toBe(true);
    expect(tags.access.delete({ req: { user: { roles: ["admin"] } } })).toBe(
      true,
    );
  });

  it("what the page says about mistakes is so", async () => {
    const mistakes = (fields: any[]) =>
      FindDefinitionProblems(
        {
          config: config(),
          collections: {},
          find: async () => ({ docs: [] }),
        } as any,
        { fields },
        { slug: "sample" },
      );
    const fields = [{ name: "title", type: "text" }];
    // Settings without effect, and settings that don't exist.
    expect(saveError({ timestamps: false, defaultSort: "x", fields })).toBe(
      undefined,
    );
    expect(load({ timestamps: false, fields }).collection.timestamps).toBe(
      true,
    );
    expect(saveError({ colour: "red", fields })).toContain("is not allowed");
    // Fields that can't be loaded can't be saved.
    expect(await mistakes(fields)).toEqual([]);
    for (const field of [
      { name: "a", type: "txt" },
      { name: "a", type: "select" },
      { name: "a", type: "text", validate: "() => true" },
      { name: "a", type: "text", admin: { condition: "() => true" } },
      { name: "a", type: "text", accessByRoles: { read: ["admin"] } },
      {
        name: "a",
        type: "blocks",
        blocks: [
          {
            slug: "b",
            fields: [
              { name: "c", type: "text", safeAdminCondition: "() => true" },
            ],
          },
        ],
      },
    ]) {
      expect(await mistakes([field])).toHaveLength(1);
      expect(load({ fields: [field] }).errors).not.toEqual([]);
    }
    expect(await mistakes([...fields, ...fields])).toHaveLength(1);
    expect(() => load({ fields: [...fields, ...fields] })).toThrow("title");
  });

  it.each(SCHEDULE_SAMPLES)("schedule %s is right", (schedule) => {
    expect(ValidateSchedule(schedule, "Europe/Rome")).toBe(true);
  });

  it("access rules have the fields of the form", () => {
    const names = AccessRules.fields.map((f: any) => f.name);
    Object.values(ACCESS_RULE_SAMPLES).forEach((rule) =>
      Object.keys(rule).forEach((name) => expect(names).toContain(name)),
    );
  });
});

/** What the form says about a document: every field, blocks included. */
const formProblems = (
  fields: any[],
  data: any,
  root: any = data,
  path = "",
): string[] => {
  const known = new Set<string>(["id", "blockType"]);
  const problems = fields.flatMap((field): string[] => {
    if (["row", "collapsible"].includes(field.type)) {
      const inner = names(field.fields);
      inner.forEach((name) => known.add(name));
      return formProblems(field.fields, pick(data, inner), root, path);
    }
    if (!field.name || field.type === "ui") return [];
    known.add(field.name);
    const at = `${path}${field.name}`;
    const value = data?.[field.name] ?? field.defaultValue;
    if (field.type === "group") {
      return formProblems(field.fields, value || {}, root, `${at}.`);
    }
    if (field.type === "blocks" || field.type === "array") {
      const tooMany = (value || []).length > (field.maxRows ?? Infinity);
      return [
        ...(tooMany ? [`${at}: too many`] : []),
        ...(value || []).flatMap((row: any, i: number) => {
          const block =
            field.type === "array"
              ? field
              : field.blocks.find((b: any) => b.slug === row.blockType);
          return block
            ? formProblems(block.fields, row, root, `${at}.${i}.`)
            : [`${at}.${i}: no such block`];
        }),
      ];
    }
    const values = [value].flat().filter((v) => v !== undefined && v !== "");
    const options = field.options?.map((o: any) => o.value ?? o);
    const wrongOption =
      options && values.some((v: any) => v !== null && !options.includes(v));
    const isShown =
      field.admin?.condition?.(root, data, { user: null }) !== false;
    const result =
      field.validate && isShown
        ? field.validate(value, {
            data: root,
            siblingData: withDefaults(fields, data),
            config: { localization: { localeCodes: ["en", "it", "de"] } },
            operation: "create",
          })
        : true;
    return [
      ...(field.required && isShown && !values.length
        ? [`${at}: missing`]
        : []),
      ...(wrongOption ? [`${at}: not an option`] : []),
      ...(result === true ? [] : [`${at}: ${result}`]),
    ];
  });
  return [
    ...problems,
    ...Object.keys(data || {})
      .filter((name) => !known.has(name))
      .map((name) => `${path}${name}: no such field`),
  ];
};
const names = (fields: any[]): string[] =>
  fields.flatMap((f) => (f.name ? [f.name] : names(f.fields || [])));
const pick = (data: any, keys: string[]) =>
  Object.fromEntries(
    Object.entries(data || {}).filter(([k]) => keys.includes(k)),
  );
const withDefaults = (fields: any[], data: any): any => ({
  ...Object.fromEntries(
    fields
      .flatMap((f) => (f.name ? [f] : f.fields || []))
      .filter((f) => f.defaultValue !== undefined)
      .map((f) => [f.name, f.defaultValue]),
  ),
  ...data,
});

/** The credentials of the page, as they are stored, by name. */
const stored = (credential: any) => {
  const taken = TakeSecrets(copy(credential));
  expect(taken.problems).toEqual([]);
  return taken.data as any;
};
const allCredentials = [
  ...TOOL_GUIDES.map(({ credential }) => credential),
  ...Object.values(OTHER_CREDENTIALS),
];

describe("samples of credentials", () => {
  it.each(allCredentials.map((c) => [c.name, c] as const))(
    "%s can be saved",
    (_name, credential) => {
      expect(
        formProblems(PipelineCredentials.fields, stored(credential)),
      ).toEqual([]);
    },
  );

  it("finds what is wrong in a sample", () => {
    const [{ credential }] = TOOL_GUIDES;
    expect(
      formProblems(PipelineCredentials.fields, {
        ...stored(credential),
        hosts: ["https://x"],
        sendHow: "x",
      }),
    ).toEqual([
      expect.stringContaining("hosts: Not a server name"),
      "sendHow: no such field",
    ]);
  });

  it("every work tool has instructions, with the names of the form", () => {
    expect(new Set(TOOL_GUIDES.flatMap((g) => g.systems))).toEqual(
      new Set(Object.keys(CONNECTORS)),
    );
    const words = (name: string) =>
      name.replace(/([A-Z])/g, " $1").replace(/^./, (c) => c.toUpperCase());
    const find = (name: string): any =>
      PipelineCredentials.fields.find((f: any) => f.name === name);
    Object.entries(FORM_LABELS).forEach(([name, label]) =>
      expect(find(name).label || words(name)).toBe(label),
    );
    Object.entries(FORM_CHOICES).forEach(([name, choices]) =>
      Object.entries(choices).forEach(([value, label]) =>
        expect(find(name).options).toContainEqual({ value, label }),
      ),
    );
  });

  it.each(TOOL_GUIDES.map((g) => [g.id, g] as const))(
    "%s: says what to enter, and its test step works",
    (_id, { credential, enter, url, address, check, systems }) => {
      // An example isn't what people enter: it needs words.
      Object.entries(credential).forEach(([field, value]) => {
        if (
          field !== "name" &&
          /example|0000|"\[[A-Z]/.test(JSON.stringify(value))
        ) {
          expect([field, enter[field]]).toEqual([field, expect.any(String)]);
        }
      });
      Object.keys(enter).forEach((field) =>
        expect(FORM_LABELS[field]).toBeDefined(),
      );
      expect(systems).toContain(check.system);
      const step = { blockType: "connector", ...check, url };
      expect(FindValueProblems(step)).toEqual([]);
      expect(Boolean(url)).toBe(!CONNECTORS[check.system].defaultUrl);
      expect(Boolean(address)).toBe(
        Boolean(url) || credential.name === "gitlab",
      );
      const [use] = CredentialUses({
        steps: [{ ...step, credential: credential.name }],
      });
      expect(CredentialMismatch(use, stored(credential))).toBeNull();
    },
  );
});

describe("samples of pipelines", () => {
  const registry = {
    name: "registry",
    type: "bearer",
    hosts: ["registry.example.com"],
    token: "x",
  };
  const credentials = new Map<string, any>(
    [...allCredentials, registry].map((c) => [c.name, stored(c)]),
  );

  it.each(Object.entries(PIPELINE_SAMPLES))(
    "%s can be saved and becomes a flow",
    (_id, { pipeline }) => {
      const checked: any = CheckDefinition({ data: copy(pipeline) } as any);
      expect(formProblems(Pipelines.fields, copy(pipeline))).toEqual([]);
      const flow = GenerateFlow({ ...checked, id: "abc" }, credentials, {
        mzingaUrl: "http://mzinga-api:3000",
      });
      expect(flow.tasks.length).toBeGreaterThan(0);
    },
  );
});

describe("filters in the help", () => {
  it("have a form that rules accept, and the wrong ones don't", () => {
    Object.values(FILTERS)
      .flat()
      .forEach(([where]) => expect(FindFilterProblem(where)).toBeNull());
    WRONG_FILTERS.forEach(([wrong, , right]) => {
      expect(FindFilterProblem(right)).toBeNull();
      if (!("stauts" in (wrong as any))) {
        expect(FindFilterProblem(wrong)).not.toBeNull();
      }
    });
  });
});
