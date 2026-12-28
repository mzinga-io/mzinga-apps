import { IsByLanguage, JoinBodies } from "../../../src/upgrade/SharedStoryBody";

const p = (text: string) => ({ children: [{ text }] });
const column = (text: string, more = {}) => ({
  id: `c-${text}`,
  width: "full",
  alignment: "left",
  richText: [p(text)],
  serialized: { html: `<p>${text}</p>` },
  ...more,
});
const content = (...columns: object[]) => ({ blockType: "content", columns });

describe("One body for all languages", () => {
  it("puts the texts of the same blocks together", () => {
    const { blocks, sameLayout } = JoinBodies(
      {
        it: [content(column("Uno")), { blockType: "mediaBlock", media: "m1" }],
        en: [content(column("One")), { blockType: "mediaBlock", media: "m1" }],
      },
      "en",
    );
    expect(sameLayout).toBe(true);
    expect(blocks).toHaveLength(2);
    expect(blocks[0].columns).toEqual([
      {
        id: "c-One",
        width: "full",
        alignment: "left",
        richText: { en: [p("One")], it: [p("Uno")] },
        serialized: { html: { en: "<p>One</p>", it: "<p>Uno</p>" } },
      },
    ]);
    expect(blocks[1]).toEqual({ blockType: "mediaBlock", media: "m1" });
  });

  it("keeps every text when the languages have other blocks", () => {
    const more = JoinBodies(
      {
        en: [content(column("1"))],
        it: [content(column("a")), content(column("b"), column("c"))],
      },
      "en",
    );
    expect(more.sameLayout).toBe(false);
    expect(more.blocks[0].columns[0].richText).toEqual({
      en: [p("1")],
      it: [p("a"), p("b"), p("c")],
    });
    expect(more.blocks[0].columns[0].serialized.html.it).toBe(
      "<p>a</p><p>b</p><p>c</p>",
    );
    const fewer = JoinBodies(
      { en: [content(column("1"), column("2"))], it: [content(column("a"))] },
      "en",
    );
    // Empty: a missing text would show the English one.
    expect(fewer.blocks[0].columns[1].richText).toEqual({
      en: [p("2")],
      it: [],
    });
    const none = JoinBodies(
      { en: [{ blockType: "mediaBlock" }], it: [content(column("a"))] },
      "en",
    );
    expect(none.blocks[1].columns[0].richText).toEqual({ it: [p("a")] });
  });

  it("works with one language, without the default one, and with forms", () => {
    expect(
      JoinBodies({ it: [content(column("a"))], en: [] }, "en").blocks[0]
        .columns[0].richText,
    ).toEqual({ it: [p("a")] });
    expect(JoinBodies({}, "en").blocks).toEqual([]);
    const form = (text: string) => ({
      blockType: "embeddedForm",
      form: "f",
      richText: [p(text)],
    });
    expect(
      JoinBodies({ en: [form("x")], it: [form("y")] }, "en").blocks[0].richText,
    ).toEqual({ en: [p("x")], it: [p("y")] });
  });

  it("tells apart the old and the new form", () => {
    expect(IsByLanguage({ en: [], it: null })).toBe(true);
    expect(IsByLanguage([])).toBe(false);
    expect(IsByLanguage(undefined)).toBe(false);
  });
});
