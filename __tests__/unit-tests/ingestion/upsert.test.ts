import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import type { CollectionConfig } from "mzinga/types";
import { EVENT_MODE_KEY } from "../../../src/events/EventContext";
import {
  DISPATCHER_MARKER,
  WebHookRegistry,
  WebHooks,
} from "../../../src/hooks/WebHooks";
import {
  IdempotencyStore,
  PENDING_TIMEOUT_MS,
  RequestHash,
} from "../../../src/ingestion/IdempotencyStore";
import type { IdempotencyCollection } from "../../../src/ingestion/IdempotencyStore";
import { GetIngestionSettings } from "../../../src/ingestion/IngestionSettings";
import { ChangeEndpoint } from "../../../src/ingestion/ChangeEndpoint";
import { SaveFileEndpoint } from "../../../src/ingestion/SaveFileEndpoint";
import { UpsertEndpoint } from "../../../src/ingestion/UpsertEndpoint";
import { ConfigUtils } from "../../../src/utils/ConfigUtils";

jest.mock("rabbitmq-client", () => ({ Connection: jest.fn() }));
jest.mock("../../../src/utils/MZingaLogger", () => ({
  MZingaLogger: {
    Instance: {
      error: jest.fn(),
      debug: jest.fn(),
      info: jest.fn(),
      warn: jest.fn(),
    },
  },
}));

type Doc = Record<string, unknown> & { id: string };

const products = (custom: object = { externalIdField: "sku" }) =>
  ({
    slug: "products",
    custom,
    fields: [
      { name: "sku", type: "text" },
      { name: "title", type: "text" },
      { name: "tags", type: "text", hasMany: true },
      { name: "label", type: "text", localized: true },
      { name: "body", type: "richText" },
    ],
  }) as unknown as CollectionConfig;

/** In-memory Local API for one collection, recording the options of each call. */
const fakePayload = (initial: Doc[] = []) => {
  const docs = [...initial];
  let nextId = 1;
  const calls: { op: string; options: Record<string, unknown> }[] = [];
  const indexes: object[] = [];
  const matches = (where: Record<string, { equals: unknown }>) => (d: Doc) =>
    Object.entries(where).every(([k, v]) => d[k] === v.equals);
  const payload = {
    find: jest.fn(async (options: Record<string, unknown>) => {
      calls.push({ op: "find", options });
      return {
        docs: docs.filter(
          matches(options.where as Record<string, { equals: unknown }>),
        ),
      };
    }),
    create: jest.fn(async (options: Record<string, unknown>) => {
      calls.push({ op: "create", options });
      const data = options.data as Record<string, unknown>;
      if (data.title === "boom") {
        throw Object.assign(new Error("The following field is invalid"), {
          data: { errors: [{ field: "title", message: "invalid" }] },
        });
      }
      const doc = { ...data, id: `new-${nextId++}` } as Doc;
      docs.push(doc);
      return doc;
    }),
    update: jest.fn(async (options: Record<string, unknown>) => {
      calls.push({ op: "update", options });
      const doc = docs.find((d) => d.id === options.id) as Doc;
      Object.assign(doc, options.data);
      return doc;
    }),
    delete: jest.fn(async (options: Record<string, unknown>) => {
      calls.push({ op: "delete", options });
      docs.splice(
        docs.findIndex((d) => d.id === options.id),
        1,
      );
      return {};
    }),
    db: {
      collections: {
        products: {
          collection: {
            createIndex: jest.fn(async (keys: object, options: object) => {
              indexes.push({ keys, options });
              return "ok";
            }),
          },
        },
      },
      connection: { db: { collection: () => fakeStoreCollection() } },
    },
  };
  return { payload, docs, calls, indexes };
};

/** In-memory MongoDB collection with the unique (scope, key) index. */
const storeEntries: Record<string, unknown>[] = [];
const fakeStoreCollection = (): IdempotencyCollection => ({
  createIndex: async () => "ok",
  insertOne: async (doc) => {
    if (storeEntries.some((e) => e.scope === doc.scope && e.key === doc.key)) {
      throw Object.assign(new Error("E11000"), { code: 11000 });
    }
    storeEntries.push({ ...doc });
  },
  findOne: async (filter: Record<string, unknown>) =>
    (storeEntries.find(
      (e) => e.scope === filter.scope && e.key === filter.key,
    ) as never) || null,
  updateOne: async (filter: Record<string, unknown>, update) => {
    const entry = storeEntries.find((e) =>
      Object.entries(filter).every(([k, v]) =>
        v instanceof Date
          ? (e[k] as Date)?.getTime() === v.getTime()
          : e[k] === v,
      ),
    );
    if (!entry) {
      return { matchedCount: 0 };
    }
    Object.assign(entry, (update as { $set: object }).$set);
    return { matchedCount: 1 };
  },
  deleteOne: async (filter: Record<string, unknown>) => {
    const index = storeEntries.findIndex((e) =>
      Object.entries(filter).every(([k, v]) => e[k] === v),
    );
    if (index >= 0) {
      storeEntries.splice(index, 1);
    }
  },
});

const fakeRes = () => {
  const res = {
    statusCode: 0,
    body: undefined as unknown,
    headers: {} as Record<string, string>,
    headersSent: false,
    status(code: number) {
      res.statusCode = code;
      return res;
    },
    json(body: unknown) {
      res.body = body;
      res.headersSent = true;
      return res;
    },
    set(name: string, value: string) {
      res.headers[name] = value;
      return res;
    },
  };
  return res;
};

const user = {
  id: "c1",
  name: "erp",
  collection: "api-clients",
  roles: ["integration"],
};

const call = async (
  endpoint: UpsertEndpoint,
  payload: unknown,
  body: unknown,
  headers: Record<string, string> = {},
  caller: unknown = user,
) => {
  const res = fakeRes();
  await endpoint.Handle(
    {
      user: caller,
      body,
      headers,
      payload,
      locale: "en",
      context: { mzingaEvent: { hops: 1 } },
    } as never,
    res as never,
  );
  return res as {
    statusCode: number;
    // Response bodies are read freely in assertions.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    body: any;
    headers: Record<string, string>;
  };
};

describe("ingestion (Phase 3)", () => {
  beforeEach(() => {
    storeEntries.length = 0;
  });

  describe("settings", () => {
    it("is off without custom.externalIdField", () => {
      expect(GetIngestionSettings(products({}))).toBeUndefined();
    });

    it("reads the external id field and the read-model flag", () => {
      expect(
        GetIngestionSettings(
          products({ externalIdField: "sku", readModel: true }),
        ),
      ).toEqual({ slug: "products", externalIdField: "sku", readModel: true });
      expect(GetIngestionSettings(products())).toMatchObject({
        readModel: false,
      });
    });

    it.each([
      ["missing", "nope", "isn't a top-level field"],
      ["hasMany", "tags", "single text, email or number"],
      ["localized", "label", "can't be localized"],
      ["wrong type", "body", "single text, email or number"],
      ["not a string", 42, "must be a field name"],
    ])("rejects a %s field", (_name, field, message) => {
      expect(
        (
          GetIngestionSettings(products({ externalIdField: field })) as {
            error: string;
          }
        ).error,
      ).toContain(message);
    });

    it("adds POST /upsert only to collections that opt in", () => {
      const withIt = products();
      const without = { ...products({}), slug: "pages", endpoints: [] };
      const invalid = products({ externalIdField: "body" });
      new ConfigUtils().AttachIngestionEndpoints([withIt, without, invalid]);
      expect(
        (withIt.endpoints as { path: string; method: string }[])[0],
      ).toMatchObject({
        path: "/upsert",
        method: "post",
      });
      expect(without.endpoints).toEqual([]);
      expect(invalid.endpoints).toBeUndefined();
    });
  });

  describe("POST /api/<slug>/upsert", () => {
    const endpoint = () =>
      new UpsertEndpoint(
        { slug: "products", externalIdField: "sku", readModel: false },
        {},
      );

    it("creates, updates and deletes by external id through the Local API", async () => {
      const { payload, docs, calls, indexes } = fakePayload([
        { id: "a", sku: "A", title: "old" },
        { id: "d", sku: "D", title: "to delete" },
      ]);
      const res = await call(endpoint(), payload, {
        docs: [
          { sku: "A", title: "new" },
          { sku: "B", title: "created" },
          { sku: "D", op: "delete" },
          { sku: "X", op: "delete" },
        ],
      });
      expect(res.statusCode).toBe(200);
      expect(res.body).toMatchObject({
        created: 1,
        updated: 1,
        deleted: 1,
        notFound: 1,
        failed: 0,
      });
      expect(res.body.results).toEqual([
        { index: 0, externalId: "A", status: "updated", id: "a" },
        { index: 1, externalId: "B", status: "created", id: "new-1" },
        { index: 2, externalId: "D", status: "deleted", id: "d" },
        { index: 3, externalId: "X", status: "notFound" },
      ]);
      expect(docs.map((d) => [d.sku, d.title])).toEqual([
        ["A", "new"],
        ["B", "created"],
      ]);
      // Access control applies, and `op` never reaches the document.
      for (const { options } of calls) {
        expect(options).toMatchObject({
          collection: "products",
          user,
          overrideAccess: false,
          depth: 0,
          locale: "en",
          context: { mzingaEvent: { hops: 1 }, [EVENT_MODE_KEY]: "perRecord" },
        });
      }
      expect(
        calls.filter((c) => c.op !== "find").map((c) => c.options.data),
      ).toEqual([
        { sku: "A", title: "new" },
        { sku: "B", title: "created" },
        undefined,
      ]);
      expect(indexes).toEqual([
        {
          keys: { sku: 1 },
          options: {
            unique: true,
            name: "mzinga_external_id_sku",
            partialFilterExpression: { sku: { $type: ["string", "number"] } },
          },
        },
      ]);
    });

    it("reports per-item failures without stopping the batch", async () => {
      const { payload } = fakePayload([
        { id: "1", sku: "DUP" },
        { id: "2", sku: "DUP" },
      ]);
      const res = await call(endpoint(), payload, {
        docs: [
          { title: "no id" },
          { sku: "Z", op: "merge" },
          { sku: "DUP", title: "x" },
          { sku: "E", title: "boom" },
          { sku: "F" },
          { sku: "F" },
        ],
      });
      expect(res.statusCode).toBe(200);
      expect(res.body.failed).toBe(5);
      expect(res.body.created).toBe(1);
      const errors = res.body.results.map((r: { error?: string }) => r.error);
      expect(errors[0]).toContain('"sku" is required');
      expect(errors[1]).toContain('op must be "upsert" or "delete"');
      expect(errors[2]).toContain("More than one document");
      expect(errors[3]).toContain("invalid");
      expect(errors[4]).toBeUndefined();
      expect(errors[5]).toContain("Duplicate");
    });

    it.each([
      [{}, '"docs" must be a non-empty array'],
      [{ docs: [] }, '"docs" must be a non-empty array'],
      [{ docs: [1] }, "must be an object"],
      [{ docs: new Array(501).fill({ sku: "a" }) }, "At most 500"],
      [{ docs: [{ sku: "a" }], events: "summary" }, "isn't available yet"],
      [
        { docs: [{ sku: "a" }], events: "all" },
        'events must be "perRecord" or "none"',
      ],
      [{ docs: [{ sku: "a" }], events: "none" }, "only allowed on read-model"],
    ])("rejects %j", async (body, message) => {
      const { payload } = fakePayload();
      const res = await call(endpoint(), payload, body);
      expect(res.statusCode).toBe(400);
      expect(res.body.errors[0].message).toContain(message);
    });

    it("needs an authenticated caller", async () => {
      const { payload } = fakePayload();
      const res = await call(
        endpoint(),
        payload,
        { docs: [{ sku: "a" }] },
        {},
        null,
      );
      expect(res.statusCode).toBe(401);
    });

    it("passes events: none to the Local API on read models", async () => {
      const { payload, calls } = fakePayload();
      const readModel = new UpsertEndpoint(
        { slug: "products", externalIdField: "sku", readModel: true },
        {},
      );
      const res = await call(readModel, payload, {
        docs: [{ sku: "A" }],
        events: "none",
      });
      expect(res.statusCode).toBe(200);
      expect(calls[1].options.context).toMatchObject({
        [EVENT_MODE_KEY]: "none",
      });
    });

    it("answers 409 when the unique index can't be created", async () => {
      const { payload } = fakePayload();
      payload.db.collections.products.collection.createIndex.mockImplementation(
        async () => {
          throw new Error("E11000 duplicate key");
        },
      );
      const res = await call(endpoint(), payload, { docs: [{ sku: "A" }] });
      expect(res.statusCode).toBe(409);
      expect(res.body.errors[0].message).toContain("Remove duplicate values");
      expect(payload.create).not.toHaveBeenCalled();
    });

    describe("Idempotency-Key", () => {
      it("replays the stored response for the same key and body", async () => {
        const { payload } = fakePayload();
        const ep = endpoint();
        const body = { docs: [{ sku: "A", title: "x" }] };
        const first = await call(ep, payload, body, {
          "idempotency-key": "batch-1",
        });
        const second = await call(ep, payload, body, {
          "idempotency-key": "batch-1",
        });
        expect(first.body.created).toBe(1);
        expect(second.body).toEqual(first.body);
        expect(second.headers["Idempotent-Replayed"]).toBe("true");
        expect(payload.create).toHaveBeenCalledTimes(1);
      });

      it("rejects the same key with a different body, and invalid keys", async () => {
        const { payload } = fakePayload();
        const ep = endpoint();
        await call(
          ep,
          payload,
          { docs: [{ sku: "A" }] },
          { "idempotency-key": "k" },
        );
        const other = await call(
          ep,
          payload,
          { docs: [{ sku: "B" }] },
          {
            "idempotency-key": "k",
          },
        );
        expect(other.statusCode).toBe(422);
        const invalid = await call(
          ep,
          payload,
          { docs: [{ sku: "B" }] },
          {
            "idempotency-key": "has space",
          },
        );
        expect(invalid.statusCode).toBe(400);
      });

      it("scopes keys to the caller", async () => {
        const { payload } = fakePayload();
        const ep = endpoint();
        const body = { docs: [{ sku: "A" }] };
        await call(ep, payload, body, { "idempotency-key": "k" });
        const other = await call(
          ep,
          payload,
          body,
          { "idempotency-key": "k" },
          {
            id: "u9",
            collection: "users",
          },
        );
        expect(other.headers["Idempotent-Replayed"]).toBeUndefined();
        expect(payload.find).toHaveBeenCalledTimes(2);
      });
    });
  });

  describe("IdempotencyStore", () => {
    it("blocks a running request and lets an abandoned one be taken over", async () => {
      let now = new Date("2026-12-14T10:00:00Z");
      const store = new IdempotencyStore(fakeStoreCollection, 24, () => now);
      const hash = RequestHash({ a: 1 });
      expect(await store.Claim("s", "k", hash)).toEqual({ kind: "new" });
      expect(await store.Claim("s", "k", hash)).toEqual({
        kind: "conflict",
        reason: "in-progress",
      });
      now = new Date(now.getTime() + PENDING_TIMEOUT_MS + 1000);
      expect(await store.Claim("s", "k", hash)).toEqual({ kind: "new" });
      await store.Complete("s", "k", { status: 200, body: { ok: true } });
      expect(await store.Claim("s", "k", hash)).toEqual({
        kind: "replay",
        response: { status: 200, body: { ok: true } },
      });
      expect(storeEntries[0].expiresAt).toEqual(
        new Date(now.getTime() + 24 * 3600 * 1000),
      );
    });

    it("frees the key after a failure", async () => {
      const store = new IdempotencyStore(fakeStoreCollection);
      await store.Claim("s", "k", "h");
      await store.Release("s", "k");
      expect(await store.Claim("s", "k", "h")).toEqual({ kind: "new" });
    });
  });

  describe("events: none in the dispatcher", () => {
    it("skips every delivery for that write, and only for it", async () => {
      const fetchMock = jest.fn(async () => ({ ok: true }));
      global.fetch = fetchMock as unknown as typeof fetch;
      const webHooks = new WebHooks(
        { HOOKSURL_PRODUCTS_AFTERCHANGE: "https://receiver.example/hook" },
        new WebHookRegistry(),
      );
      const hooks = webHooks.AttachToCollection(products()).hooks;
      const dispatcher = ([] as unknown[])
        .concat(hooks.afterChange)
        .find(
          (fn) => (fn as { [DISPATCHER_MARKER]?: string })?.[DISPATCHER_MARKER],
        ) as (args: object) => Promise<unknown>;
      await dispatcher({
        doc: { id: "1" },
        context: { [EVENT_MODE_KEY]: "none" },
      });
      expect(fetchMock).not.toHaveBeenCalled();
      await dispatcher({
        doc: { id: "1" },
        context: { [EVENT_MODE_KEY]: "perRecord" },
      });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });
  });

  describe("change by Mzinga ID, for pipelines", () => {
    const change = async (
      docs: Doc[],
      body: object,
      { drafts = true, headers = {}, query = {}, locale = "it" } = {},
    ) => {
      const { payload, calls } = fakePayload(docs);
      const findByID = jest.fn(async ({ id }: any) => {
        const doc = docs.find((d) => d.id === id);
        if (!doc) {
          throw new Error("The requested resource was not found.");
        }
        return doc;
      });
      const res = fakeRes();
      await new ChangeEndpoint("stories").Handle(
        {
          user,
          body,
          headers,
          query,
          locale,
          context: {},
          payload: {
            ...payload,
            findByID,
            collections: { stories: { config: { versions: { drafts } } } },
          },
        } as never,
        res as never,
      );
      return { res: res as any, calls, findByID };
    };

    it.each([
      ["published", undefined, false],
      ["draft", undefined, true],
      ["draft", "keep", true],
      ["published", "draft", true],
      ["draft", "publish", false],
    ])("a %s document, saved as %s", async (_status, saveAs, draft) => {
      const { res, calls, findByID } = await change([{ id: "s1", _status }], {
        docs: [{ id: "s1", title: "Ciao", _status: "x" }],
        saveAs,
      });
      expect(res.body).toMatchObject({ updated: 1, created: 0, failed: 0 });
      expect(calls.map((c) => c.op)).toEqual(["update"]);
      expect(calls[0].options).toMatchObject({
        id: "s1",
        locale: "it",
        user,
        overrideAccess: false,
        draft,
        data: { title: "Ciao", _status: draft ? "draft" : "published" },
      });
      expect(Object.keys(calls[0].options.data as object)).toEqual([
        "title",
        "_status",
      ]);
      if (findByID.mock.calls.length) {
        expect(findByID.mock.calls[0][0]).toMatchObject({
          draft: true,
          user,
          overrideAccess: false,
        });
      }
    });

    it("sends only the fields to a collection without drafts", async () => {
      const { calls } = await change(
        [{ id: "s1" }],
        { docs: [{ id: "s1", title: "Ciao" }], saveAs: "draft" },
        { drafts: false },
      );
      expect(calls[0].options.data).toEqual({ title: "Ciao" });
      expect(calls[0].options).not.toHaveProperty("draft");
    });

    it("never creates, and never deletes", async () => {
      const { res, calls } = await change([{ id: "s1" }], {
        docs: [
          { id: "gone", title: "x" },
          { title: "x" },
          { id: "s1", op: "delete" },
        ],
      });
      expect(res.body.failed).toBe(3);
      expect(res.body.results.map((r: any) => r.error)).toEqual([
        expect.stringContaining("not found"),
        expect.stringContaining("required"),
        expect.stringContaining("only changed"),
      ]);
      expect(calls).toEqual([]);
    });

    it("refuses a language that Mzinga doesn't have", async () => {
      const refused = fakeRes();
      await new ChangeEndpoint("stories").Handle(
        {
          user,
          body: { docs: [{ id: "s1" }] },
          query: { locale: "xx" },
        } as never,
        refused as never,
      );
      expect(refused.statusCode).toBe(400);
    });

    it("refuses another way to save", async () => {
      const { res } = await change([], { docs: [{ id: "1" }], saveAs: "x" });
      expect(res.statusCode).toBe(400);
    });

    it("has keys of its own, for each language", async () => {
      const docs = [{ id: "s1", _status: "published" }];
      const body = { docs: [{ id: "s1", title: "x" }] };
      const headers = { "idempotency-key": "change:1" };
      const it_ = { headers, query: { locale: "it" } };
      expect((await change(docs, body, it_)).calls).toHaveLength(1);
      const again = await change(docs, body, it_);
      expect(again.calls).toHaveLength(0);
      expect(again.res.headers["Idempotent-Replayed"]).toBe("true");
      const other = { headers, query: { locale: "en" }, locale: "en" };
      expect((await change(docs, body, other)).res.statusCode).toBe(422);
    });
  });

  describe("save-file, for pipelines", () => {
    const upload = {
      name: "a.csv",
      data: Buffer.from("a"),
      mimetype: "text/csv",
      size: 1,
      truncated: false,
    };
    const save = async (
      payload: unknown,
      body: object = {},
      headers: Record<string, string> = {},
      file: unknown = upload,
      caller: unknown = user,
    ) => {
      const res = fakeRes();
      await new SaveFileEndpoint("files").Handle(
        { user: caller, body, headers, payload, files: { file } } as never,
        res as never,
      );
      return res;
    };

    it("creates with the caller's rights, and updates with an id", async () => {
      const { payload, calls } = fakePayload([{ id: "d1" }]);
      const res = await save(payload, {
        data: { title: "T" },
        filename: "è.csv",
      });
      expect(res.statusCode).toBe(200);
      expect(res.headers["Cache-Control"]).toBe("no-store");
      expect(calls[0].op).toBe("create");
      expect(calls[0].options).toMatchObject({
        collection: "files",
        user,
        overrideAccess: false,
        data: { title: "T" },
        file: { name: "è.csv", mimetype: "text/csv", size: 1 },
      });
      await save(payload, { id: "d1" });
      expect(calls[1]).toMatchObject({
        op: "update",
        options: { id: "d1", overrideAccess: false, file: { name: "a.csv" } },
      });
    });

    it("gives the first answer again for the same key", async () => {
      const { payload, calls } = fakePayload();
      const key = { "idempotency-key": "abc:1" };
      const first = await save(payload, {}, key);
      const other = { ...upload, data: Buffer.from("b") };
      const again = await save(payload, {}, key, other);
      expect(again.body).toEqual(first.body);
      expect(again.headers["Idempotent-Replayed"]).toBe("true");
      expect(calls).toHaveLength(1);
      // Another caller can't get the answer with the same key.
      await save(payload, {}, key, upload, { ...user, id: "c2", name: "crm" });
      expect(calls).toHaveLength(2);
    });

    it("frees the key when the file isn't saved", async () => {
      const { payload, calls } = fakePayload();
      const key = { "idempotency-key": "abc:2" };
      const failed = await save(payload, { data: { title: "boom" } }, key);
      expect(failed.statusCode).toBe(500);
      expect(JSON.stringify(failed.body)).not.toContain("boom");
      expect((await save(payload, {}, key)).statusCode).toBe(200);
      expect(calls).toHaveLength(2);
      payload.create.mockRejectedValueOnce(
        Object.assign(new Error("Not allowed"), { status: 403 }) as never,
      );
      expect(await save(payload)).toMatchObject({
        statusCode: 403,
        body: { errors: [{ message: "Not allowed" }] },
      });
    });

    it.each([
      ["nobody", 401, {}, {}, upload, null],
      ["no file", 400, {}, {}, null, user],
      ["two files", 400, {}, {}, [upload, upload], user],
      ["too large", 413, {}, {}, { ...upload, truncated: true }, user],
      ["data as text", 400, { data: "x" }, {}, upload, user],
      ["bad key", 400, {}, { "idempotency-key": "a b" }, upload, user],
    ])("refuses: %s", async (_name, status, body, headers, file, caller) => {
      const { payload, calls } = fakePayload();
      const res = await save(payload, body, headers as never, file, caller);
      expect(res.statusCode).toBe(status);
      expect(calls).toHaveLength(0);
    });

    it("is added to collections with files, only with pipelines on", () => {
      const paths = (enabled: string) => {
        const utils = new ConfigUtils();
        (utils as any).config = { Env: { KESTRA_ENABLED: enabled } };
        const made: any[] = [
          { slug: "files", upload: {}, fields: [] },
          { slug: "stories", fields: [] },
        ];
        utils.AttachIngestionEndpoints(made);
        return made.map((c) => (c.endpoints || []).map((e: any) => e.path));
      };
      const both = ["/change", "/translation/texts", "/translation"];
      expect(paths("true")).toEqual([["/save-file", ...both], both]);
      expect(paths("false")).toEqual([[], []]);
    });
  });
});
