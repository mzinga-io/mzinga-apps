import {
  FromMarkedText,
  ToMarkedText,
} from "../../../src/translation/MarkedText";

const link = (text: string) => ({
  type: "link",
  url: "https://example.com",
  children: [{ text }],
});
const source = [
  { text: "The " },
  { text: "new", bold: true },
  { text: " <page>\nsee " },
  link("our & docs"),
  { text: "run()", code: true },
];
const text =
  'The <x id="1">new</x> &lt;page&gt;<n/>see <x id="2">our &amp; docs</x><x id="3"/>';

describe("A paragraph as one text with marks", () => {
  it("goes there and back", () => {
    expect(ToMarkedText(source).text).toBe(text);
    expect(FromMarkedText(text, source)).toEqual([
      { text: "The " },
      { text: "new", bold: true },
      { text: " <page>\nsee " },
      link("our & docs"),
      { text: "run()", code: true },
    ]);
  });

  it("lets a translator move the words, and use bold or a link twice", () => {
    expect(
      FromMarkedText(
        `<x id='3'/>Vedi<n></n><x id="2">i nostri</x> <x id="2">doc</x>: <x id="1">nuova</x>&#39;&nbsp;pagina`,
        source,
      ),
    ).toEqual([
      { text: "run()", code: true },
      { text: "Vedi\n" },
      link("i nostri"),
      { text: " " },
      link("doc"),
      { text: ": " },
      { text: "nuova", bold: true },
      { text: "'\u00a0pagina" },
    ]);
  });

  it("keeps a text before and after a link", () => {
    expect(FromMarkedText('<x id="1">a</x>', [link("b")])).toEqual([
      { text: "" },
      link("a"),
      { text: "" },
    ]);
  });

  it.each([
    ["mark 1 is missing", text.replace(/<x id="1">new<\/x>/, "new")],
    ["mark 9 isn't in the source", `${text}<x id="9"/>`],
    ["mark 3 is there twice", `${text}<x id="3"/>`],
    ["mark 1 doesn't end", '<x id="1">a'],
    ["a mark ends that didn't start", `a</x>${text}`],
    ["marks that aren't in the source", `<script>${text}`],
    ["other line breaks", text.replace("<n/>", "")],
  ])("refuses: %s", (message, translated) => {
    expect(() => FromMarkedText(translated, source)).toThrow(message);
  });
});
