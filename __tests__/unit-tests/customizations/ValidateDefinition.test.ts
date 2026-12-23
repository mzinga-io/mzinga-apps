jest.mock("mzinga/dist/collections/config/schema", () => ({
  __esModule: true,
  default: { validateAsync: async () => ({}) },
}));
jest.mock("../../../src/utils/ConfigUtils", () => ({
  ConfigUtils: class {
    GetUnknownRoles = () => [];
    TransformCollection = (_: unknown, c: unknown) => c;
  },
}));
jest.mock("../../../src/utils/RolesRegistry", () => ({
  RolesRegistry: { Refresh: async () => undefined },
}));
import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import {
  RefuseIfReferenced,
  ValidateDefinition,
} from "../../../src/customizations/ValidateDefinition";
import { CollectionCatalog } from "../../../src/utils/CollectionCatalog";

const reqWith = (stored: any[]) => {
  const find = jest.fn(async ({ where }: any) => {
    const slug = where?.and?.[0]?.slug?.equals;
    const not = where?.and?.[1]?.id?.not_equals ?? where?.id?.not_equals;
    return {
      docs: stored.filter((d) => (!slug || d.slug === slug) && d.id !== not),
    };
  });
  return {
    req: {
      payload: { find, collections: {}, config: { collections: [] } },
    } as any,
    find,
  };
};
const data = (name: string, slug?: string) => ({
  name,
  ...(slug ? { slug } : {}),
  jsonDefinition: { json: { fields: [] } as Record<string, any> },
});

describe("definition validation", () => {
  beforeEach(() => CollectionCatalog.SetBuiltIn(["stories"]));

  it("writes the slug into the definition", async () => {
    const saved = await ValidateDefinition(reqWith([]).req, data("Red Books"));
    expect(saved.jsonDefinition.json.slug).toBe("red-books");
  });

  it("refuses a slug another definition has, drafts and extensions included", async () => {
    const { req } = reqWith([{ id: "1", name: "Books", slug: "books" }]);
    await expect(ValidateDefinition(req, data("books"))).rejects.toMatchObject({
      status: 409,
      message: expect.stringContaining(
        'already used by the custom entity "Books"',
      ),
    });
    const extension = data("other", "books");
    extension.jsonDefinition.json.extends = { collection: "users" };
    await expect(ValidateDefinition(req, extension)).rejects.toMatchObject({
      status: 409,
    });
  });

  it("lets a definition keep its slug, even one it already shares", async () => {
    const { req, find } = reqWith([
      { id: "1", slug: "books" },
      { id: "2", slug: "books" },
    ]);
    await ValidateDefinition(req, data("books"), { id: "1", slug: "books" });
    expect(find).not.toHaveBeenCalled();
    await expect(
      ValidateDefinition(req, data("books"), { id: "3", slug: "films" }),
    ).rejects.toMatchObject({ status: 409 });
  });

  it("tells a served custom entity from a plugin collection", async () => {
    const { req } = reqWith([{ id: "1", name: "Books", slug: "books" }]);
    req.payload.collections = { books: {}, forms: {} };
    CollectionCatalog.AddCustomEntity("books");
    await expect(ValidateDefinition(req, data("books"))).rejects.toMatchObject({
      status: 409,
    });
    await expect(
      ValidateDefinition(req, data("books"), { id: "1", slug: "books" }),
    ).resolves.toBeDefined();
    await expect(ValidateDefinition(req, data("forms"))).rejects.toMatchObject({
      status: 400,
    });
    CollectionCatalog.RemoveCustomEntity("books");
  });

  it("refuses built-in slugs and missing definitions", async () => {
    const { req } = reqWith([]);
    await expect(
      ValidateDefinition(req, data("stories")),
    ).rejects.toMatchObject({
      status: 400,
    });
    await expect(ValidateDefinition(req, { name: "x" } as any)).rejects.toThrow(
      "The definition is missing",
    );
  });

  it("refuses to remove a definition others point to", async () => {
    const books = {
      id: "1",
      slug: "books",
      jsonDefinition: { json: { slug: "books" } },
    };
    const loans = {
      id: "2",
      slug: "loans",
      jsonDefinition: {
        json: {
          slug: "loans",
          fields: [{ name: "book", type: "relationship", relationTo: "books" }],
        },
      },
    };
    const { req } = reqWith([books, loans]);
    await expect(RefuseIfReferenced(req, books)).rejects.toThrow(
      '"books" is referenced by loans',
    );
    await expect(RefuseIfReferenced(req, loans)).resolves.toBeUndefined();
  });
});
