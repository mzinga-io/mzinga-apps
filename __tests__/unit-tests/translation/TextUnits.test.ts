import {
  FindUnits,
  Fingerprint,
  IsChosen,
  IsEmptyValue,
  TextsOf,
  TranslatableNames,
  WithTexts,
} from "../../../src/translation/TextUnits";

const localized = (name: string, type = "text", more = {}) => ({
  name,
  type,
  localized: true,
  ...more,
});
const fields: any[] = [
  { type: "row", fields: [localized("title")] },
  { name: "code", type: "text" },
  localized("choice", "select"),
  {
    type: "tabs",
    tabs: [
      { name: "seo", fields: [localized("description", "textarea")] },
      { label: "x", fields: [localized("note", "textarea")] },
    ],
  },
  {
    name: "body",
    type: "blocks",
    blocks: [
      {
        slug: "content",
        fields: [
          {
            name: "columns",
            type: "array",
            fields: [
              localized("richText", "richText"),
              {
                name: "serialized",
                type: "group",
                admin: { hidden: true },
                fields: [localized("html")],
              },
            ],
          },
        ],
      },
      { slug: "media", fields: [{ name: "media", type: "upload" }] },
    ],
  },
  localized("old", "blocks", {
    blocks: [
      {
        slug: "quote",
        fields: [
          { name: "text", type: "text" },
          { name: "url", type: "text" },
          { name: "size", type: "number" },
          { name: "made", type: "text", admin: { hidden: true } },
        ],
      },
    ],
  }),
];
const p = (text: string) => ({ children: [{ text }] });
const doc = {
  title: "Hello",
  code: "A1",
  choice: "a",
  seo: { description: "One\n\n  Two  \n42" },
  body: [
    { id: "m", blockType: "media", media: "1" },
    {
      id: "b",
      blockType: "content",
      columns: [
        { id: "c", richText: [p("Text"), p("")], serialized: { html: "x" } },
      ],
    },
  ],
  old: [
    {
      id: "q",
      blockType: "quote",
      text: "Said",
      url: "https://example.com",
      size: 2,
      made: "<p>",
    },
  ],
};

describe("The texts of a document", () => {
  const units = FindUnits(fields, doc, {
    title: "Ciao",
    body: [
      doc.body[0],
      { id: "b", columns: [{ id: "c", richText: [p("T")] }] },
    ],
  });

  it("are found with the definition", () => {
    expect(TranslatableNames(fields)).toEqual([
      "title",
      "seo.description",
      "note",
      "body.columns.richText",
      "old",
    ]);
    expect(units.map((u) => [u.path, u.name, u.target !== undefined])).toEqual([
      ["title", "title", true],
      ["seo.description", "seo.description", false],
      ["body.b.columns.c.richText", "body.columns.richText", true],
      ["old", "old", false],
    ]);
    expect(units[2].at).toEqual(["body", 1, "columns", 0, "richText"]);
    expect(IsChosen("body.columns.richText", ["body"])).toBe(true);
    expect(IsChosen("bodywork", ["body"])).toBe(false);
  });

  it("are lines and paragraphs; addresses, numbers and choices stay", () => {
    expect(units.map(TextsOf)).toEqual([
      ["Hello"],
      ["One", "Two"],
      ["Text"],
      ["Said"],
    ]);
    expect(WithTexts(units[1], ["Uno", "Due"])).toBe("Uno\n\n  Due  \n42");
    expect(WithTexts(units[3], ["Detto"])).toEqual([
      {
        blockType: "quote",
        text: "Detto",
        url: "https://example.com",
        size: 2,
      },
    ]);
    expect(() => WithTexts(units[1], ["Uno"])).toThrow(/missing: Two/);
    expect(() => WithTexts(units[0], ["<b>Ciao</b>"])).toThrow(/marks/);
  });

  it("have a fingerprint without the IDs of rows", () => {
    expect(Fingerprint([{ id: "1", a: 1, b: null }])).toBe(
      Fingerprint([{ a: 1, id: "2" }]),
    );
    expect(Fingerprint("a")).not.toBe(Fingerprint("b"));
  });

  it("are empty also when the editor left a paragraph", () => {
    const field = { type: "richText" };
    expect(IsEmptyValue(field, [p("")])).toBe(true);
    expect(IsEmptyValue(field, [p("a")])).toBe(false);
    expect(IsEmptyValue({ type: "text" }, "")).toBe(true);
    expect(IsEmptyValue({ type: "blocks" }, [])).toBe(true);
  });
});
