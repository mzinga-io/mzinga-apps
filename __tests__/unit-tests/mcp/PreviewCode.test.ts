import {
  IsPreviewCode,
  MakePreviewCode,
  PREVIEW_MS,
} from "../../../src/mcp/PreviewCode";

const content = ["c1", "role", { id: "x", value: { a: 1, b: [1, 2] } }];

describe("Preview codes", () => {
  it("are good for the same content, whatever the order of its keys", () => {
    const code = MakePreviewCode("s", content, 1000);
    expect(IsPreviewCode("s", code, content, 1000)).toBe(true);
    const reordered = ["c1", "role", { value: { b: [1, 2], a: 1 }, id: "x" }];
    expect(IsPreviewCode("s", code, reordered, 1000)).toBe(true);
  });

  it("aren't good for other content, another secret or later", () => {
    const code = MakePreviewCode("s", content, 1000);
    const other = ["c1", "role", { id: "x", value: { a: 1, b: [2, 1] } }];
    expect(IsPreviewCode("s", code, other, 1000)).toBe(false);
    expect(IsPreviewCode("t", code, content, 1000)).toBe(false);
    expect(IsPreviewCode("s", code, content, 1000 + PREVIEW_MS)).toBe(false);
  });

  it("can't be made to last longer, or made up", () => {
    const [, signature] = MakePreviewCode("s", content, 1000).split(".");
    const later = (10 ** 15).toString(36);
    for (const code of [`${later}.${signature}`, "", ".", "x", `${later}.`]) {
      expect(IsPreviewCode("s", code, content, 1000)).toBe(false);
    }
  });

  it("need a secret", () => {
    expect(() => MakePreviewCode("", content)).toThrow();
  });
});
