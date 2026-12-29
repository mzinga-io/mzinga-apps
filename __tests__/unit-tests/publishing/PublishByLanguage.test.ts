import {
  LanguagesOnSite,
  Publish,
  StateOfLanguages,
  WithLanguages,
} from "../../../src/publishing/PublishByLanguage";

const fields: any[] = [
  { name: "title", type: "text", localized: true },
  { name: "image", type: "text" },
  {
    type: "tabs",
    tabs: [
      {
        name: "seo",
        fields: [{ name: "description", type: "text", localized: true }],
      },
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
            fields: [{ name: "text", type: "text", localized: true }],
          },
        ],
      },
    ],
  },
];
const collection = { fields, titleField: "title" };
const languages = ["en", "it"];
const column = (id: string, en?: string, it?: string) => ({
  id,
  text: { ...(en && { en }), ...(it && { it }) },
});
const doc = (en?: string, it?: string, more: any = {}) => ({
  _status: "published",
  title: { ...(en && { en }), ...(it && { it }) },
  image: "a",
  seo: { description: { ...(en && { en }), ...(it && { it }) } },
  body: [{ id: "b", blockType: "content", columns: [column("c", en, it)] }],
  ...more,
});
const publish = (
  incoming: any,
  published: any,
  language?: string,
  mode?: any,
) => Publish(collection, { incoming, published, language, languages, mode });

describe("publish by language", () => {
  it("publishes one language of a new document; the other stays a draft", () => {
    const result = publish(
      doc("Hi", "Ciao"),
      doc("Hi", "Ciao", { _status: "draft" }),
      "en",
    );
    expect(result.published).toEqual(
      doc("Hi", undefined, { publishedLanguages: ["en"] }),
    );
    expect(result.draft).toEqual(
      doc("Hi", "Ciao", { _status: "draft", publishedLanguages: ["en"] }),
    );
  });
  it("keeps the published text of the other language, and its changes as a draft", () => {
    const now = doc("Hi", "Ciao", { publishedLanguages: ["en", "it"] });
    const incoming = doc("Hello", "Ciao ciao", { image: "b" });
    const result = publish(incoming, now, "en");
    expect(result.published).toEqual(
      doc("Hello", "Ciao", {
        image: "b",
        publishedLanguages: ["en", "it"],
        seo: { description: { en: "Hello", it: "Ciao" } },
      }),
    );
    expect(result.draft?.title).toEqual({ en: "Hello", it: "Ciao ciao" });
    expect(result.draft?.body[0].columns[0].text.it).toBe("Ciao ciao");
  });
  it("makes no draft when nothing is left", () => {
    const now = doc("Hi", "Ciao", { publishedLanguages: ["it", "en"] });
    const result = publish(doc("Hello", "Ciao"), now, "en");
    expect(result.draft).toBeUndefined();
    expect(result.published.publishedLanguages).toEqual(["en", "it"]);
  });
  it("adds the second language", () => {
    const now = doc("Hi", undefined, { publishedLanguages: ["en"] });
    const result = publish(doc("Hi", "Ciao"), now, "it");
    expect(result.published).toEqual(
      doc("Hi", "Ciao", { publishedLanguages: ["en", "it"] }),
    );
    expect(result.draft).toBeUndefined();
  });
  it("keeps a draft that the change doesn't know", () => {
    const now = doc("Hi", undefined, { publishedLanguages: ["en"] });
    const newest = doc("Hi", "Ciao", { _status: "draft" });
    const change = doc("Hi", undefined, { image: "b" });
    const publishWith = (more: any) =>
      Publish(collection, {
        incoming: change,
        newest,
        published: now,
        language: "en",
        languages,
        ...more,
      });
    expect(publishWith({}).published.title).toEqual({ en: "Hi" });
    expect(publishWith({}).draft).toMatchObject({
      image: "b",
      title: { en: "Hi", it: "Ciao" },
    });
    expect(publishWith({ mode: "all" }).published.title.it).toBe("Ciao");
    expect(
      publishWith({ incoming: { ...change, _status: "draft" } }).published.title
        .it,
    ).toBe("Ciao");
  });
  it("never puts a language back that was taken off", () => {
    const now = doc("Hi", undefined, { publishedLanguages: ["en"] });
    const result = publish(doc("Hi", "Ciao", { image: "b" }), now, "en");
    expect(result.published.title).toEqual({ en: "Hi" });
    expect(result.published.publishedLanguages).toEqual(["en"]);
    expect(result.draft?.title.it).toBe("Ciao");
  });
  it("finds rows by ID; the text of a new row isn't published for the others", () => {
    const now = doc("Hi", "Ciao", { publishedLanguages: languages });
    const incoming = doc("Hi", "Ciao");
    incoming.body[0].columns = [
      column("n", "New", "Nuovo"),
      column("c", "Hi", "Ciao 2"),
    ];
    const { published, draft } = publish(incoming, now, "en");
    expect(published.body[0].columns).toEqual([
      column("n", "New"),
      column("c", "Hi", "Ciao"),
    ]);
    expect(draft?.body[0].columns).toEqual(incoming.body[0].columns);
  });
  it("publishes all languages with a title", () => {
    expect(
      publish(doc("Hi", "Ciao"), null, "en", "all").published
        .publishedLanguages,
    ).toEqual(languages);
    expect(
      publish(doc("Hi", " "), null, "en", "all").published.publishedLanguages,
    ).toEqual(["en"]);
  });
  it("takes a language off; the last one makes it a draft", () => {
    const now = doc("Hi", "Ciao", {
      publishedLanguages: languages,
      id: "1",
      updatedAt: "x",
    });
    const newest = doc("Hi 2", "Ciao 2");
    const { published, draft } = publish(newest, now, "it", "remove");
    expect(published).toEqual(
      doc("Hi", undefined, { publishedLanguages: ["en"] }),
    );
    expect(draft).toEqual(
      doc("Hi 2", "Ciao 2", { _status: "draft", publishedLanguages: ["en"] }),
    );
    const last = publish(newest, published, "en", "remove");
    expect(last.published).toMatchObject({
      _status: "draft",
      publishedLanguages: [],
      title: newest.title,
    });
    expect(last.draft).toBeUndefined();
  });
  it("unpublishes every language", () => {
    expect(
      publish(doc("Hi", "Ciao", { _status: "draft" }), doc("Hi", "Ciao"), "en"),
    ).toEqual({
      published: doc("Hi", "Ciao", {
        _status: "draft",
        publishedLanguages: [],
      }),
    });
  });
  it("restores a version with the languages it had", () => {
    const version = doc("Hi", undefined, { publishedLanguages: ["en"] });
    expect(
      publish(version, doc("New", "Nuovo", { publishedLanguages: languages }))
        .published,
    ).toEqual(version);
  });
  it("documents from before are on the site in the languages with a title", () => {
    expect(LanguagesOnSite(collection, doc("Hi"), languages)).toEqual(["en"]);
    expect(
      LanguagesOnSite(
        collection,
        doc("Hi", "Ciao", { _status: "draft" }),
        languages,
      ),
    ).toEqual([]);
    expect(
      LanguagesOnSite({ fields, titleField: "image" }, doc("Hi"), languages),
    ).toEqual(languages);
  });
  it("says the state of each language", () => {
    const now = doc("Hi", "Ciao", { publishedLanguages: languages });
    const state = (newest: any, from: any = now) =>
      StateOfLanguages(collection, newest, from, languages);
    expect(state(now)).toEqual({
      languages: { en: "published", it: "published" },
      sharedChanges: false,
    });
    expect(state(doc("Hi", "Ciao 2"))).toEqual({
      languages: { en: "published", it: "changed" },
      sharedChanges: false,
    });
    expect(state(doc("Hi", "Ciao", { image: "b" }))).toEqual({
      languages: { en: "published", it: "published" },
      sharedChanges: true,
    });
    expect(
      state(doc("Hi"), doc("Hi", undefined, { _status: "draft" })),
    ).toEqual({
      languages: { en: "draft", it: "empty" },
      sharedChanges: false,
    });
  });
  it("leaves its input as it is", () => {
    const incoming = doc("Hi", "Ciao");
    const before = JSON.stringify(incoming);
    WithLanguages(fields, incoming, undefined, ["it"]);
    publish(incoming, doc("A", "B"), "en");
    expect(JSON.stringify(incoming)).toBe(before);
  });
});
