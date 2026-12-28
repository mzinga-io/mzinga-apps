import { KeepBlockIds } from "../../../src/hooks/StoryBodyHooks";

const originalDoc = {
  body: [
    { id: "b1", blockType: "content", columns: [{ id: "c1" }, { id: "c2" }] },
    { id: "b2", blockType: "mediaBlock" },
  ],
};
const sent = () => [
  { blockType: "content", columns: [{ richText: 1 }, { richText: 2 }] },
  { blockType: "mediaBlock" },
];

describe("The blocks of a story, written by a program", () => {
  it("are the same ones when nothing but the IDs is missing", async () => {
    const data = await KeepBlockIds({ data: { body: sent() }, originalDoc });
    expect(data.body).toEqual([
      {
        id: "b1",
        blockType: "content",
        columns: [
          { id: "c1", richText: 1 },
          { id: "c2", richText: 2 },
        ],
      },
      { id: "b2", blockType: "mediaBlock" },
    ]);
  });

  it("are left as they come otherwise", async () => {
    for (const data of [
      {},
      { body: sent().slice(1) },
      { body: [{ ...sent()[0], id: "x" }, sent()[1]] },
      { body: [{ ...sent()[0], columns: [{}] }, sent()[1]] },
    ]) {
      expect(await KeepBlockIds({ data, originalDoc })).toBe(data);
      expect(await KeepBlockIds({ data })).toBe(data);
    }
  });
});
