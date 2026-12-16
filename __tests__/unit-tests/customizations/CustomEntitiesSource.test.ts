import fs from "fs";
import mongoose from "mongoose";
import os from "os";
import path from "path";
import { Slugs } from "../../../src/collections/Slugs";
import { CustomEntities } from "../../../src/customizations/CustomEntities";
import {
  CUSTOM_ENTITIES_DB_COLLECTION,
  CUSTOM_ENTITIES_SLUG,
  CustomEntitiesStore,
  FileImportState,
  StoredDefinition,
  ToStoredDefinition,
} from "../../../src/customizations/CustomEntitiesStore";
import { ImportCustomEntityFiles } from "../../../src/customizations/ImportCustomEntityFiles";

class MemoryStore implements CustomEntitiesStore {
  constructor(
    public definitions: StoredDefinition[] = [],
    public state: FileImportState | null = null,
  ) {}
  async LoadDefinitions() {
    return this.definitions;
  }
  async LoadFileImportState() {
    return this.state;
  }
  async SaveFileImportState(state: FileImportState) {
    this.state = state;
  }
}

const repoRoot = path.resolve(__dirname, "../../..");
let tenantDir: string;
let tenant: string;

const writeDefinition = (folder: string, file: string, content: object) => {
  const dir = path.join(tenantDir, "custom-entities", folder);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, file), `module.exports = ${JSON.stringify(content)};`);
};

beforeEach(() => {
  tenantDir = fs.mkdtempSync(path.join(os.tmpdir(), "mzinga-tenant-"));
  // FSUtils resolves the tenant folder from the repository root.
  tenant = path.relative(repoRoot, tenantDir);
});

afterEach(() => {
  fs.rmSync(tenantDir, { recursive: true, force: true });
});

describe("CustomEntitiesStore", () => {
  it("uses the collection's slug and the name mongoose gives its MongoDB collection", () => {
    expect(CUSTOM_ENTITIES_SLUG).toBe(Slugs.CustomEntities);
    expect(CUSTOM_ENTITIES_DB_COLLECTION).toBe(mongoose.pluralize()(Slugs.CustomEntities));
  });

  it("reads the definition and its slug from a document", () => {
    expect(
      ToStoredDefinition({ slug: "books", jsonDefinition: { json: { fields: [] } } }),
    ).toEqual({ slug: "books", definition: { slug: "books", fields: [] } });
    expect(ToStoredDefinition({ slug: "x", jsonDefinition: null })).toBeNull();
  });
});

describe("CustomEntities.LoadDefinitions", () => {
  it("returns the collection's definitions and the files that were never imported", async () => {
    writeDefinition("definitions", "books.js", { fields: [{ name: "title", type: "text" }] });
    writeDefinition("definitions", "films.js", { fields: [] });
    writeDefinition("drops", "albums.js", { fields: [] });
    const store = new MemoryStore([{ slug: "books", definition: { slug: "books", fields: [] } }]);

    const definitions = await new CustomEntities(tenant, store).LoadDefinitions();

    expect(definitions.map((d) => d.slug).sort()).toEqual(["albums", "books", "films"]);
    // The collection wins over the file with the same slug.
    expect(definitions.find((d) => d.slug === "books")?.definition.fields).toEqual([]);
  });

  it("never reads files that were imported, even after their definition is deleted", async () => {
    writeDefinition("definitions", "books.js", { fields: [] });
    const store = new MemoryStore([], { importedSlugs: ["books"] });

    expect(await new CustomEntities(tenant, store).LoadDefinitions()).toEqual([]);
  });

  it("infers fields for sample documents in payloads", async () => {
    writeDefinition("payloads", "events.js", { title: "x", seats: 3, open: true });

    const [events] = await new CustomEntities(tenant, new MemoryStore()).LoadDefinitions();

    expect(events.definition.fields).toEqual([
      { name: "title", type: "text" },
      { name: "seats", type: "number" },
      { name: "open", type: "checkbox" },
    ]);
  });

  it("fails when the database can't be read", async () => {
    const store = new MemoryStore();
    store.LoadDefinitions = () => Promise.reject(new Error("no database"));

    await expect(new CustomEntities(tenant, store).GetAll()).rejects.toThrow("no database");
  });
});

describe("ImportCustomEntityFiles", () => {
  const payloadWith = (create: jest.Mock) => ({ create }) as any;

  it("moves files into the collection once and records them", async () => {
    writeDefinition("definitions", "books.js", { fields: [] });
    writeDefinition("drops", "films.js", { labels: { plural: "Films" }, fields: [] });
    const store = new MemoryStore();
    const create = jest.fn().mockResolvedValue({});
    const customEntities = new CustomEntities(tenant, store);

    const result = await ImportCustomEntityFiles(payloadWith(create), customEntities);

    expect(result.imported.sort()).toEqual(["books", "films"]);
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        collection: Slugs.CustomEntities,
        draft: false,
        overrideAccess: true,
        data: expect.objectContaining({
          name: "Films",
          slug: "films",
          _status: "published",
          jsonDefinition: { json: { labels: { plural: "Films" }, fields: [], slug: "films" } },
        }),
      }),
    );
    expect(store.state?.importedSlugs.sort()).toEqual(["books", "films"]);

    create.mockClear();
    await ImportCustomEntityFiles(payloadWith(create), customEntities);
    expect(create).not.toHaveBeenCalled();
  });

  it("records files that the collection already has without creating them again", async () => {
    writeDefinition("definitions", "books.js", { fields: [] });
    const store = new MemoryStore([{ slug: "books", definition: { slug: "books" } }]);
    const create = jest.fn();

    const result = await ImportCustomEntityFiles(payloadWith(create), new CustomEntities(tenant, store));

    expect(result.superseded).toEqual(["books"]);
    expect(create).not.toHaveBeenCalled();
    expect(store.state?.importedSlugs).toEqual(["books"]);
  });

  it("keeps reading files that can't be imported, and retries them", async () => {
    writeDefinition("definitions", "broken.js", { fields: [] });
    const store = new MemoryStore();
    const create = jest.fn().mockRejectedValue(new Error("Unknown role(s) in accessByRoles"));
    const customEntities = new CustomEntities(tenant, store);

    const result = await ImportCustomEntityFiles(payloadWith(create), customEntities);

    expect(result.failed).toEqual([{ slug: "broken", reason: "Unknown role(s) in accessByRoles" }]);
    expect(store.state?.importedSlugs).toEqual([]);
    expect((await customEntities.LoadDefinitions()).map((d) => d.slug)).toEqual(["broken"]);
  });
});
