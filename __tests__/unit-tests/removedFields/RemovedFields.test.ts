import { CreateAfterChange } from "../../../src/audit/AuditHooks";
import {
  ForOthers,
  LeaveOutRemovedFields,
  RETURN_REMOVED_FIELDS_ENV,
  WithoutRemovedFields,
} from "../../../src/removedFields/RemovedFields";
import {
  UnknownInPath,
  WithoutRemovedFieldsInQueries,
} from "../../../src/removedFields/RemovedFieldsInQueries";

const text = (name: string, more = {}) => ({ name, type: "text", ...more });
const fields: any[] = [
  text("title", { localized: true }),
  { type: "row", fields: [text("inRow")] },
  { name: "address", type: "group", fields: [text("city")] },
  { name: "links", type: "array", fields: [text("url")] },
  {
    name: "body",
    type: "blocks",
    blocks: [{ slug: "quote", fields: [text("words")] }],
  },
  {
    type: "tabs",
    tabs: [
      { label: "One", fields: [text("inTab")] },
      { name: "seo", fields: [text("description")] },
    ],
  },
  { name: "anything", type: "json" },
  { name: "author", type: "relationship", relationTo: "people" },
];
const people: any[] = [
  text("name"),
  {
    name: "cv",
    type: "blocks",
    blocks: [{ slug: "job", fields: [text("at")] }],
  },
];

afterEach(() => {
  delete process.env[RETURN_REMOVED_FIELDS_ENV];
});

describe("values without a field", () => {
  const read = (doc: any, locales?: string[]) => {
    const removed: string[] = [];
    const result = WithoutRemovedFields(doc, fields, {
      locales,
      onRemoved: (path) => removed.push(path),
    });
    return { result, removed };
  };

  it("are left out at every level", () => {
    const { result, removed } = read({
      id: "1",
      createdAt: "c",
      updatedAt: "u",
      _status: "published",
      title: "T",
      old: "x",
      inRow: "r",
      inTab: "t",
      address: { city: "Turin", zip: "10138" },
      links: [{ id: "a", url: "/", label: "x" }],
      body: [
        { id: "b", blockType: "quote", blockName: "n", words: "w", by: "x" },
        { id: "c", blockType: "gone", secret: "x" },
      ],
      seo: { description: "d", keywords: "x" },
      anything: { free: { of: "rules" } },
      author: { id: "2", name: "N", other: "kept: its own hook decides" },
    });
    expect(result).toEqual({
      id: "1",
      createdAt: "c",
      updatedAt: "u",
      _status: "published",
      title: "T",
      inRow: "r",
      inTab: "t",
      address: { city: "Turin" },
      links: [{ id: "a", url: "/" }],
      body: [{ id: "b", blockType: "quote", blockName: "n", words: "w" }],
      seo: { description: "d" },
      anything: { free: { of: "rules" } },
      author: { id: "2", name: "N", other: "kept: its own hook decides" },
    });
    expect(removed).toEqual([
      "old",
      "address.zip",
      "links.label",
      "body.by",
      'body (block "gone")',
      "seo.keywords",
    ]);
  });

  it("are left out of each language of a record with all of them", () => {
    const localized: any[] = [
      {
        name: "links",
        type: "array",
        localized: true,
        fields: [text("url")],
      },
      {
        name: "address",
        type: "group",
        localized: true,
        fields: [text("city")],
      },
    ];
    expect(
      WithoutRemovedFields(
        {
          links: { en: [{ url: "/", old: 1 }], it: [] },
          address: { en: { city: "Turin", zip: 1 }, it: { city: "Torino" } },
        },
        localized,
        { locales: ["en", "it"] },
      ),
    ).toEqual({
      links: { en: [{ url: "/" }], it: [] },
      address: { en: { city: "Turin" }, it: { city: "Torino" } },
    });
  });

  it("keeps empty values, dates and IDs as they are", () => {
    const date = new Date();
    class ObjectId {}
    const _id = new ObjectId();
    const { result } = read({
      _id,
      createdAt: date,
      address: null,
      links: null,
    });
    expect(result).toEqual({
      _id,
      createdAt: date,
      address: null,
      links: null,
    });
    expect(result._id).toBe(_id);
    expect(WithoutRemovedFields(null, fields)).toBeNull();
  });

  it("doesn't change the record it gets", () => {
    const doc = { address: { city: "Turin", zip: "1" }, old: 1 };
    read(doc);
    expect(doc).toEqual({ address: { city: "Turin", zip: "1" }, old: 1 });
  });
});

describe("the hook", () => {
  const collection: any = { slug: "books", fields };
  const run = (hooks: any[], doc: any) =>
    hooks.reduce((d, hook) => hook({ collection, doc: d }) || d, doc);

  it("is the first and is there once", () => {
    const adds = ({ doc }: any) => ({ ...doc, computed: 1 });
    collection.hooks = { afterRead: [adds] };
    LeaveOutRemovedFields([collection]);
    LeaveOutRemovedFields([collection]);
    expect(collection.hooks.afterRead).toHaveLength(2);
    expect(run(collection.hooks.afterRead, { id: 1, old: 1 })).toEqual({
      id: 1,
      computed: 1,
    });
  });

  it("follows the setting", () => {
    process.env[RETURN_REMOVED_FIELDS_ENV] = "true";
    expect(run(collection.hooks.afterRead, { id: 1, old: 1 }).old).toBe(1);
    const doc = { old: 1 };
    expect(ForOthers(doc, { collection })).toBe(doc);
  });
});

describe("the audit log", () => {
  it("doesn't record a removed field as a change", async () => {
    const written: any[] = [];
    const payload = {
      collections: { "audit-logs": {}, "audit-log": {} },
      create: async ({ data }: any) => written.push(data),
    };
    await CreateAfterChange("books")({
      collection: { slug: "books", fields },
      doc: { id: "1", inRow: "new" },
      previousDoc: { id: "1", inRow: "before", old: "x" },
      operation: "update",
      req: { payload, context: {} },
    });
    expect(JSON.stringify(written)).toContain("inRow");
    expect(JSON.stringify(written)).not.toContain("old");
  });
});

describe("asking for a removed field", () => {
  const options = {
    locales: ["en", "it"],
    fieldsOf: (slug: string) => (slug === "people" ? people : undefined),
  };

  it.each([
    "id",
    "createdAt",
    "_status",
    "title",
    "title.en",
    "inRow",
    "inTab",
    "address.city",
    "links.url",
    "links.0.url",
    "links.id",
    "body.words",
    "body.0.words",
    "body.blockType",
    "seo.description",
    "anything.free.of",
    "author",
    "author.name",
    "author.id",
    "author.cv.at",
  ])("knows %s", (path) => {
    expect(UnknownInPath(path, fields, options)).toBeUndefined();
  });

  it.each([
    ["old", false],
    ["address.zip", false],
    ["links.label", false],
    ["body.by", true],
    ["body.0.by", true],
    ["author.cv.old", true],
    ["author.old", false],
  ])("doesn't know %s", (path, insideBlocks) => {
    expect(UnknownInPath(path, fields, options)).toEqual({ insideBlocks });
  });

  const adapter = () => {
    const asked: any[] = [];
    const answer = (query: any) => asked.push(query);
    const db = WithoutRemovedFieldsInQueries(() => ({
      payload: {
        collections: {
          books: { config: { fields } },
          people: { config: { fields: people } },
        },
        config: { localization: { localeCodes: ["en", "it"] } },
      },
      find: answer,
      count: answer,
      queryDrafts: answer,
      findVersions: answer,
    }))({});
    return { asked, db };
  };

  it("sorts as usual instead of by an unknown field", async () => {
    const { asked, db } = adapter();
    await db.find({ collection: "books", sort: "-old" });
    await db.find({ collection: "books", sort: "-title" });
    await db.queryDrafts({ collection: "books", sort: "version.old" });
    await db.queryDrafts({ collection: "books", sort: "-version.title" });
    await db.findVersions({ collection: "books", sort: "-updatedAt" });
    await db.findVersions({ collection: "books", sort: "parent" });
    expect(asked.map(({ sort }) => sort)).toEqual([
      undefined,
      "-title",
      undefined,
      "-version.title",
      "-updatedAt",
      "parent",
    ]);
  });

  it("refuses a filter on an unknown field inside blocks", async () => {
    const { asked, db } = adapter();
    const by = (path: string) => ({
      and: [{ or: [{ [path]: { equals: "x" } }] }],
    });
    for (const [name, path] of [
      ["find", "body.by"],
      ["count", "body__by"],
      ["queryDrafts", "version.body.by"],
      ["findVersions", "version.body.by"],
    ]) {
      await expect(
        db[name]({ collection: "books", where: by(path) }),
      ).rejects.toMatchObject({ status: 400 });
    }
    expect(asked).toEqual([]);
    await db.find({ collection: "books", where: by("body.words") });
    await db.find({ collection: "not-there", where: by("body.by") });
    expect(asked).toHaveLength(2);
  });

  it("follows the setting", async () => {
    process.env[RETURN_REMOVED_FIELDS_ENV] = "true";
    const { asked, db } = adapter();
    await db.find({ collection: "books", sort: "old" });
    expect(asked[0].sort).toBe("old");
  });
});
