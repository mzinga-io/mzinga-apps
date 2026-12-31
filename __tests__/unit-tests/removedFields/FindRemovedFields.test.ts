import {
  FindRemovedFields,
  NameRemovedFieldsAtStartup,
} from "../../../src/removedFields/FindRemovedFields";
import { MZingaLogger } from "../../../src/utils/MZingaLogger";

const docs = [
  { _id: 3, title: "c", old: "x", none: null, empty: "" },
  { _id: 2, title: "b", old: "y", address: { zip: 1 } },
  { _id: 1, title: "a", oldest: 1 },
];
const payload = (records: any[] = docs): any => {
  const cursor = (list: any[]) => ({
    sort() {
      return this;
    },
    limit(n: number) {
      list = list.slice(0, n);
      return this;
    },
    async *[Symbol.asyncIterator]() {
      yield* list;
    },
  });
  return {
    config: { localization: { localeCodes: ["en"] } },
    collections: {
      books: {
        config: {
          fields: [
            { name: "title", type: "text" },
            { name: "address", type: "group", fields: [] },
          ],
        },
      },
      "no-model": { config: { fields: [] } },
    },
    db: {
      collections: { books: { collection: { find: () => cursor(records) } } },
    },
  };
};

describe("FindRemovedFields", () => {
  it("counts the records with a value, without empty ones", async () => {
    expect(await FindRemovedFields(payload())).toEqual([
      { collection: "books", path: "address.zip", records: 1 },
      { collection: "books", path: "old", records: 2 },
      { collection: "books", path: "oldest", records: 1 },
    ]);
  });

  it("can look at the newest records only", async () => {
    const found = await FindRemovedFields(payload(), { newest: 1 });
    expect(found.map(({ path }) => path)).toEqual(["old"]);
  });
});

describe("NameRemovedFieldsAtStartup", () => {
  it("names each field once and never throws", async () => {
    const info = jest.fn();
    const warn = jest.fn();
    const logger = jest
      .spyOn(MZingaLogger, "Instance", "get")
      .mockReturnValue({ info, warn } as any);
    try {
      await NameRemovedFieldsAtStartup(payload());
      await NameRemovedFieldsAtStartup(payload());
      expect(info).toHaveBeenCalledTimes(3);
      expect(info.mock.calls[0][0]).toContain('"books"');
      await NameRemovedFieldsAtStartup({} as any);
      expect(warn).toHaveBeenCalledTimes(1);
    } finally {
      logger.mockRestore();
    }
  });
});
