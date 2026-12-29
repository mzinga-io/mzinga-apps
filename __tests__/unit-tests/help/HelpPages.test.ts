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
    expect(HELP_PAGES.map(({ id }) => id).sort()).toEqual(
      Object.keys(HELP_TITLES).sort(),
    );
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

  it("what the page says about mistakes is so", () => {
    const fields = [{ name: "title", type: "text" }];
    // Settings without effect, and settings that don't exist.
    expect(saveError({ timestamps: false, defaultSort: "x", fields })).toBe(
      undefined,
    );
    expect(load({ timestamps: false, fields }).collection.timestamps).toBe(
      true,
    );
    expect(saveError({ colour: "red", fields })).toContain("is not allowed");
    // Fields are checked when they are loaded, not when they are saved.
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
      expect(saveError({ fields: [field] })).toBeUndefined();
      expect(load({ fields: [field] }).errors).not.toEqual([]);
    }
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
