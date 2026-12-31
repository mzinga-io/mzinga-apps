import { describe, expect, it } from "@jest/globals";
import { CheckCustomEntities } from "../../../src/scripts/checkCustomEntities";

describe("check of the stored custom entities", () => {
  it("lists the mistakes of each definition, drafts included", async () => {
    const docs = [
      {
        id: "1",
        slug: "books",
        jsonDefinition: { json: { fields: [{ name: "a", type: "text" }] } },
      },
      {
        id: "2",
        slug: "films",
        _status: "draft",
        jsonDefinition: {
          json: {
            fields: [
              { name: "a", type: "txt" },
              { name: "book", type: "relationship", relationTo: "books" },
            ],
          },
        },
      },
      { id: "3", slug: "empty" },
    ];
    const payload: any = {
      collections: {},
      config: { collections: [] },
      find: async () => ({ docs }),
    };
    expect(await CheckCustomEntities(payload)).toEqual([
      { slug: "books", status: "published", problems: [] },
      {
        slug: "films",
        status: "draft",
        problems: [
          {
            path: "fields.0.type",
            message: expect.stringContaining('"txt"'),
          },
        ],
      },
      {
        slug: "empty",
        status: "published",
        problems: [{ path: "", message: "The definition is empty." }],
      },
    ]);
  });
});
