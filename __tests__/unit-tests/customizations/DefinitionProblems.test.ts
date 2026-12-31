import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from "@jest/globals";
import { IMPORTED_SLUGS_CONTEXT } from "../../../src/customizations/CustomEntitiesConstants";
import {
  Closest,
  FIELD_TYPES,
} from "../../../src/customizations/DefinitionProblems";
import {
  DefinitionError,
  FindDefinitionProblems,
  ValidateDefinition,
} from "../../../src/customizations/ValidateDefinition";
import { FIELD_TYPES as HELP_TYPES } from "../../../src/help/pages/CustomEntities";
import { SendError } from "../../../src/management/ManagementApi";
import { CustomEntityTemplates } from "../../../src/statics/custom-entities";
import { CollectionCatalog } from "../../../src/utils/CollectionCatalog";
import { RolesRegistry } from "../../../src/utils/RolesRegistry";

const text = (name: string) => ({ name, type: "text" });
const payloadWith = (stored: any[] = []): any => {
  const collections = [
    { slug: "tags", fields: [text("name"), text("description")] },
    { slug: "media", upload: {}, fields: [] },
    { slug: "users", fields: [] },
  ];
  return {
    collections: Object.fromEntries(collections.map((c) => [c.slug, {}])),
    config: {
      collections,
      localization: { locales: ["en", "it"], defaultLocale: "en" },
      editor: { validate: () => true },
    },
    find: jest.fn(async () => ({ docs: stored })),
  };
};
const stored = (id: string, slug: string, json: any = {}) => ({
  id,
  slug,
  jsonDefinition: { json: { slug, ...json } },
});
const problems = (definition: any, docs: any[] = [], id?: string) =>
  FindDefinitionProblems(payloadWith(docs), definition, { slug: "books", id });
const messages = async (fields: any[], docs: any[] = []) =>
  (await problems({ fields }, docs)).map(({ message }) => message);

describe("mistakes in a custom entity definition", () => {
  beforeEach(() => {
    jest.spyOn(RolesRegistry, "Refresh").mockResolvedValue(undefined as any);
  });
  afterEach(() => jest.restoreAllMocks());

  it("knows every type of field of the help", () => {
    HELP_TYPES.forEach(([type]) => expect(FIELD_TYPES).toContain(type));
  });

  it.each(HELP_TYPES)("accepts the sample of %s", async (_t, _h, _s, field) => {
    expect(await problems({ fields: [field] })).toEqual([]);
  });

  it.each(
    CustomEntityTemplates.filter(({ value }) => value !== "ExtensionEntity"),
  )("accepts the template $value", async ({ definition }) => {
    expect(await problems(definition)).toEqual([]);
  });

  it("names the field and the type that was probably meant", async () => {
    expect(
      await problems({
        fields: [
          text("title"),
          {
            name: "address",
            type: "group",
            fields: [text("street"), { name: "city", type: "txt" }],
          },
          { name: "active", type: "boolean" },
          { name: "body", type: "richtext" },
          { name: "odd", type: "something" },
          { name: "none" },
        ],
      }),
    ).toEqual([
      {
        path: "fields.1.fields.1.type",
        message:
          'Field "address.city": the type "txt" doesn\'t exist. Did you mean "text"?',
      },
      {
        path: "fields.2.type",
        message:
          'Field "active": the type "boolean" doesn\'t exist. Did you mean "checkbox"?',
      },
      {
        path: "fields.3.type",
        message:
          'Field "body": the type "richtext" doesn\'t exist. Did you mean "richText"?',
      },
      {
        path: "fields.4.type",
        message: 'Field "odd": the type "something" doesn\'t exist.',
      },
      {
        path: "fields.5.type",
        message: 'Field "none": "type" is missing, for example "text".',
      },
    ]);
  });

  it("looks inside arrays, blocks, rows, collapsible sections and tabs", async () => {
    const wrong = { name: "x", type: "txt" };
    const found = await problems({
      fields: [
        { name: "lines", type: "array", fields: [wrong] },
        {
          name: "content",
          type: "blocks",
          blocks: [{ slug: "quote", fields: [wrong] }],
        },
        { type: "row", fields: [wrong] },
        {
          type: "tabs",
          tabs: [
            { label: "One", fields: [{ ...wrong, name: "y" }] },
            { name: "seo", fields: [wrong] },
          ],
        },
        {
          type: "collapsible",
          label: "More",
          fields: [{ ...wrong, name: "z" }],
        },
      ],
    });
    expect(found.map(({ path }) => path)).toEqual([
      "fields.0.fields.0.type",
      "fields.1.blocks.0.fields.0.type",
      "fields.2.fields.0.type",
      "fields.3.tabs.0.fields.0.type",
      "fields.3.tabs.1.fields.0.type",
      "fields.4.fields.0.type",
    ]);
    expect(found.map(({ message }) => message.split(":")[0])).toEqual([
      'Field "lines.x"',
      'Field "content.quote.x"',
      'Field "x"',
      'Field "y"',
      'Field "seo.x"',
      'Field "z"',
    ]);
  });

  it("finds missing and repeated names", async () => {
    expect(
      await messages([
        { type: "text" },
        text("a"),
        text("a"),
        { type: "row", fields: [text("a")] },
        { name: "g", type: "group", fields: [text("a"), text("b"), text("b")] },
        { type: "tabs", tabs: [{ name: "g", fields: [text("a")] }] },
        text("with.dot"),
        "title",
      ]),
    ).toEqual([
      'Field 1: "name" is missing.',
      'Field "a": the name is used twice. Rename one of the two fields.',
      'Field "a": the name is used twice. Rename one of the two fields.',
      'Field "g.b": the name is used twice in "g". Rename one of the two fields.',
      'Tab "g": the name is used twice. Rename one of the two fields.',
      'Field "with.dot": the name can\'t have a dot.',
      'Field 8: it must be an object with "name" and "type".',
    ]);
  });

  it("finds options without a value", async () => {
    expect(
      await messages([
        { name: "a", type: "select" },
        { name: "b", type: "select", options: [{ label: "Paid" }, "ok", ""] },
        { name: "c", type: "radio", options: [{ label: "One", value: 1 }] },
        { name: "d", type: "radio", options: [{ value: "x" }] },
      ]),
    ).toEqual([
      'Field "a": a "select" needs "options", a list of texts or of objects with "label" and "value".',
      'Field "b": option 1 ("Paid") has no "value".',
      'Field "b": option 3 is empty.',
      'Field "c": the value of option 1 ("One") must be a text: write "1" in quotes.',
      'Field "d": option 1 ("x") has no "label".',
    ]);
  });

  it("finds relationships to collections that don't exist", async () => {
    const link = (relationTo?: any, type = "relationship") => ({
      name: "link",
      type,
      ...(relationTo ? { relationTo } : {}),
    });
    expect(await messages([link("tag")])).toEqual([
      'Field "link": the collection "tag" doesn\'t exist. Did you mean "tags"?',
    ]);
    expect(await messages([link(["tags", "suppliers"])])).toEqual([
      'Field "link": the collection "suppliers" doesn\'t exist. Create it first, or correct the slug.',
    ]);
    expect(await messages([link()])).toEqual([
      'Field "link": "relationTo" is missing: the slug of the collection it points to.',
    ]);
    expect(await messages([link(undefined, "upload")])).toHaveLength(1);
    // Itself, and one that is stored but not served here yet.
    expect(await messages([link("books")])).toEqual([]);
    expect(
      await messages([link("suppliers")], [stored("2", "suppliers")]),
    ).toEqual([]);
    // An extension isn't a collection.
    expect(
      await messages(
        [link("more-tags")],
        [stored("2", "more-tags", { extends: { collection: "tags" } })],
      ),
    ).toHaveLength(1);
  });

  it("finds wrong settings, and names the ones for functions", async () => {
    expect(
      await messages([
        { ...text("a"), requird: true },
        { ...text("b"), admin: { widht: "50%" } },
        { ...text("c"), validate: "() => true" },
        { ...text("d"), admin: { condition: "() => true" } },
        { ...text("e"), access: { read: "() => true" } },
        { ...text("f"), minLength: "many" },
        { ...text("g"), safeAdminCondition: "(data) =>" },
        { ...text("h"), safeHooksBeforeChange: "({ value }) => value" },
        {
          name: "i",
          type: "relationship",
          relationTo: "tags",
          defaultValue: "1",
        },
        {
          name: "j",
          type: "blocks",
          blocks: [
            {
              slug: "k",
              fields: [{ ...text("l"), safeAccess: { read: "() => true" } }],
            },
          ],
        },
        { name: "m", type: "group" },
        { name: "n", type: "row", fields: [] },
        { type: "tabs", tabs: [{ fields: [] }] },
      ]),
    ).toEqual([
      'Field "a": the setting "requird" doesn\'t exist. Did you mean "required"?',
      'Field "b": the setting "admin.widht" doesn\'t exist. Did you mean "width"?',
      'Field "c": "validate" can\'t be used in a definition.',
      'Field "d": "admin.condition" can\'t be used in a definition: use "safeAdminCondition".',
      'Field "e": "access" can\'t be used in a definition: use "safeAccess".',
      'Field "f": "minLength" must be a number.',
      expect.stringContaining(
        'Field "g": the function in "safeAdminCondition" can\'t be read:',
      ),
      'Field "h": "safeHooksBeforeChange" must be a list of functions, also for one: ["({ value }) => value"].',
      'Field "i": a "relationship" can\'t have a "defaultValue".',
      'Field "j.k.l": "safeAccess" doesn\'t work inside "blocks".',
      'Field "m": "fields" is missing, the list of the fields inside it.',
      'Field "n": a "row" has no "name".',
      'Field 13: "tabs.0.label" is missing.',
    ]);
  });

  it("checks the settings of the collection in the same list", async () => {
    expect(
      await problems({
        colour: "red",
        accessByRoles: { read: ["nobody"] },
        safeAccess: { read: "({ req }) =>" },
        fields: [{ name: "a", type: "txt" }],
      }),
    ).toEqual([
      { path: "accessByRoles", message: expect.stringContaining("nobody") },
      {
        path: "safeAccess.read",
        message: expect.stringContaining("can't be read"),
      },
      { path: "fields.0.type", message: expect.stringContaining("txt") },
    ]);
    expect(await problems({ colour: "red", fields: [] })).toEqual([
      { path: "colour", message: 'The setting "colour" doesn\'t exist.' },
    ]);
    expect(await problems({})).toEqual([
      { path: "fields", message: '"fields" must be a list of fields.' },
    ]);
  });

  it("still accepts options written for 0.x", async () => {
    expect(
      await messages([
        {
          name: "tag",
          type: "relationship",
          relationTo: "tags",
          allowCreate: false,
        },
      ]),
    ).toEqual([]);
  });

  describe("extensions", () => {
    const extend = (json: any, docs: any[] = [], id?: string) =>
      problems({ extends: { collection: "tags", ...json } }, docs, id).then(
        (found) => found.map(({ path, message }) => `${path}: ${message}`),
      );

    it("checks their fields and the collection they change", async () => {
      expect(await extend({ fields: [text("color")] })).toEqual([]);
      expect(await extend({})).toEqual([]);
      expect(await extend({ fields: [{ name: "c", type: "txt" }] })).toEqual([
        expect.stringContaining("extends.fields.0.type"),
      ]);
      expect(await extend({ collection: "tgs" })).toEqual([
        'extends.collection: The collection to extend, "tgs", doesn\'t exist. Did you mean "tags"?',
      ]);
    });

    it("refuses a name the collection has, which would stop the start", async () => {
      expect(await extend({ fields: [text("description")] })).toEqual([
        expect.stringContaining('"tags" already has a field with this name'),
      ]);
      expect(
        await extend({
          fields: [text("description")],
          hiddenFields: ["description"],
        }),
      ).toEqual([]);
      const other = stored("2", "colors", {
        extends: { collection: "tags", fields: [text("color")] },
      });
      expect(await extend({ fields: [text("color")] }, [other])).toHaveLength(
        1,
      );
      // Saving the same one again.
      expect(await extend({ fields: [text("color")] }, [other], "2")).toEqual(
        [],
      );
    });

    it("doesn't take its own fields in the running collection for others", async () => {
      const payload = payloadWith();
      jest
        .spyOn(CollectionCatalog, "FieldsBeforeExtensions")
        .mockReturnValue([text("name")]);
      payload.config.collections[0].fields.push(text("color"));
      expect(
        await FindDefinitionProblems(
          payload,
          { extends: { collection: "tags", fields: [text("color")] } },
          { slug: "x" },
        ),
      ).toEqual([]);
    });
  });

  describe("when it is saved", () => {
    const save = (json: any, original?: any, status = "published", ctx = {}) =>
      ValidateDefinition(
        { payload: payloadWith(), context: ctx } as any,
        {
          name: "Books",
          slug: "books",
          _status: status,
          jsonDefinition: { json },
        },
        original,
      );
    const broken = () => ({
      fields: [
        { name: "a", type: "txt" },
        { name: "b", type: "select" },
      ],
    });

    it("refuses it with all the mistakes", async () => {
      const error: any = await save(broken()).catch((e) => e);
      expect(error).toBeInstanceOf(DefinitionError);
      expect(error.status).toBe(400);
      expect(error.message).toMatch(/^The definition has 2 mistakes\. /);
      expect(error.data).toEqual([
        {
          field: "jsonDefinition",
          message: error.problems.map((p: any) => p.message).join("\n"),
        },
      ]);

      const res: any = { json: jest.fn() };
      res.status = jest.fn(() => res);
      SendError({} as any, res, error);
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({
        errors: [
          {
            code: "invalid",
            path: "definition.fields.0.type",
            message: expect.stringContaining('"txt"'),
          },
          {
            code: "invalid",
            path: "definition.fields.1.options",
            message: expect.stringContaining('"options"'),
          },
        ],
      });
    });

    it("lets one with an old mistake be taken offline, not published again", async () => {
      const original = {
        id: "1",
        slug: "books",
        jsonDefinition: { json: { ...broken(), slug: "books" } },
      };
      await expect(save(broken(), original, "draft")).resolves.toBeDefined();
      await expect(save(broken(), original)).rejects.toThrow("2 mistakes");
      await expect(
        save({ ...broken(), admin: {} }, original, "draft"),
      ).rejects.toThrow("2 mistakes");
    });

    it("lets files imported together point to each other", async () => {
      const json = {
        fields: [{ name: "l", type: "relationship", relationTo: "loans" }],
      };
      await expect(save(json)).rejects.toThrow("loans");
      await expect(
        save(json, undefined, "published", {
          [IMPORTED_SLUGS_CONTEXT]: ["books", "loans"],
        }),
      ).resolves.toBeDefined();
    });
  });

  it("suggests only close words", () => {
    expect(Closest("relationshp", FIELD_TYPES)).toBe("relationship");
    expect(Closest("zzz", FIELD_TYPES)).toBeUndefined();
  });
});
