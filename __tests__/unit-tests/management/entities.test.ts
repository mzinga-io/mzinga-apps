import { describe, expect, it, jest } from "@jest/globals";
import {
  AUDIT_ACTION_CONTEXT,
  AUDIT_DETAILS_CONTEXT,
} from "../../../src/audit/AuditLog";
import { ToDefinitionVersion } from "../../../src/customizations/DefinitionStatus";
import {
  createEntity,
  deleteEntity,
  entitiesEndpoints,
  getEntityStatus,
  listDeletedEntities,
  putEntity,
  restoreEntity,
} from "../../../src/management/entitiesEndpoints";
import { OpenApiDocument } from "../../../src/management/openapi";

const deletion = (id: string, slug: string, extra: any = {}) => ({
  id,
  createdAt: `2026-12-2${id}T10:00:00.000Z`,
  actor: { type: "user", label: "admin@example.com" },
  details: {
    definition: {
      name: slug.toUpperCase(),
      slug,
      _status: "published",
      jsonDefinition: {
        kind: "collection",
        json: { slug, fields: [], ...extra },
      },
    },
  },
});

const setup = (deletions: any[], existing: any[] = []) => {
  const create = jest.fn(async ({ data }: any) => ({
    id: "new",
    ...data,
    applyStatus: "pending",
    restartRequired: false,
  }));
  const payload = {
    find: jest.fn(async ({ collection, where }: any) => {
      if (collection !== "audit-log") return { docs: existing };
      const slug = where["details.definition.slug"]?.equals;
      return {
        docs: deletions.filter(
          (d) => !slug || d.details?.definition?.slug === slug,
        ),
      };
    }),
    create,
    logger: { error: jest.fn() },
  };
  const res: any = {
    set: () => res,
    status: (code: number) => ((res.statusCode = code), res),
    json: (body: unknown) => ((res.body = body), res),
  };
  const req: any = {
    user: { id: "u1", roles: ["admin"], collection: "users" },
    payload,
    params: {},
    query: {},
    context: {},
  };
  return { req, res, create };
};

describe("management API: deleted entities", () => {
  it("requires an admin", async () => {
    const { req, res } = setup([]);
    await listDeletedEntities({ ...req, user: null }, res);
    expect(res.statusCode).toBe(401);
    await restoreEntity({ ...req, user: { roles: ["editor"] } }, res);
    expect(res.statusCode).toBe(403);
  });

  it("lists the newest deletion of each slug that no definition uses", async () => {
    const { req, res } = setup(
      [
        deletion("3", "books"),
        deletion("2", "books"),
        deletion("2", "films"),
        deletion("1", "badges", { extends: { collection: "users" } }),
        { id: "0", createdAt: "x", details: null },
      ],
      [{ slug: "films" }],
    );
    await listDeletedEntities(req, res);
    expect(res.statusCode).toBe(200);
    expect(
      res.body.docs.map((d: any) => [d.slug, d.deletedAt, d.extends]),
    ).toEqual([
      ["books", "2026-12-23T10:00:00.000Z", null],
      ["badges", "2026-12-21T10:00:00.000Z", "users"],
    ]);
  });

  it("restores a definition as it was, on behalf of the caller", async () => {
    const { req, res, create } = setup([deletion("3", "books")]);
    req.query = { restart: "true" };
    req.params = { slug: "books" };
    await restoreEntity(req, res);
    expect(res.statusCode).toBe(201);
    expect(res.body).toMatchObject({ slug: "books", applyStatus: "pending" });
    const args = create.mock.calls[0][0];
    expect(args).toMatchObject({
      collection: "customEntities",
      overrideAccess: false,
      user: req.user,
      draft: false,
      data: {
        name: "BOOKS",
        slug: "books",
        _status: "published",
        jsonDefinition: { kind: "collection", json: { slug: "books" } },
      },
      context: {
        [AUDIT_ACTION_CONTEXT]: "restore",
        [AUDIT_DETAILS_CONTEXT]: { deletedEntryId: "3" },
      },
    });
    expect(args.req.query.restart).toBe("true");
    // The audit context stays on the child request.
    expect(req.context).toEqual({});
  });

  it("answers 404 without a deletion and passes on refusals", async () => {
    const { req, res, create } = setup([deletion("3", "books")]);
    req.params = { slug: "other" };
    await restoreEntity(req, res);
    expect(res.statusCode).toBe(404);
    create.mockRejectedValueOnce(
      Object.assign(new Error("already used"), { status: 409 }) as never,
    );
    req.params = { slug: "books" };
    await restoreEntity(req, res);
    expect(res.statusCode).toBe(409);
    expect(res.body.errors[0].code).toBe("conflict");
  });
});

describe("management API: entities", () => {
  const stored = (slug: string, json: any = {}, extra: any = {}) => ({
    id: `id-${slug}`,
    slug,
    name: slug,
    _status: "published",
    updatedAt: "2026-12-22T10:00:00.000Z",
    jsonDefinition: {
      kind: "SimpleEntity",
      json: { slug, fields: [{ name: "title", type: "text" }], ...json },
    },
    ...extra,
  });
  const setup = (docs: any[], instances: any[] = [], count = 0) => {
    const countDocuments = jest.fn(async () => count);
    const payload: any = {
      find: jest.fn(async ({ where }: any) => ({
        docs: docs.filter((d) => d.slug === where?.slug?.equals),
      })),
      create: jest.fn(async ({ data }: any) => ({ id: "new", ...data })),
      update: jest.fn(async ({ id, data }: any) => ({ id, ...data })),
      delete: jest.fn(async () => ({ restartRequired: true })),
      db: {
        collections: { books: { countDocuments }, users: { countDocuments } },
        connection: {
          db: {
            collection: () => ({
              find: () => ({ toArray: async () => instances }),
            }),
          },
        },
      },
      logger: { error: jest.fn() },
    };
    const res: any = {
      headers: {},
      set: (k: string, v: string) => ((res.headers[k] = v), res),
      status: (code: number) => ((res.statusCode = code), res),
      json: (body: unknown) => ((res.body = body), res),
    };
    const req: any = {
      user: { id: "u1", roles: ["admin"], collection: "users" },
      payload,
      params: {},
      query: {},
      headers: {},
      context: {},
    };
    return { req, res, payload, countDocuments };
  };
  const title = { name: "title", type: "text" };

  it("requires an admin on every route, and documents every route", async () => {
    for (const { handler } of entitiesEndpoints as any[]) {
      const { req, res } = setup([]);
      await handler({ ...req, user: { roles: ["editor"] } }, res);
      expect(res.statusCode).toBe(403);
    }
    const { paths } = OpenApiDocument() as any;
    for (const { path, method } of entitiesEndpoints as any[]) {
      const documented = path
        .replace("/management/v1", "")
        .replace(":slug", "{slug}");
      expect(paths[documented]?.[method]).toBeDefined();
    }
  });

  it.each([
    ["no definition", {}, "definition"],
    ["an unknown field", { definition: {}, fields: [] }, "fields"],
    ["a wrong status", { definition: {}, status: "live" }, "status"],
    ["another slug", { definition: {}, slug: "films" }, "slug"],
    [
      "another slug inside",
      { definition: { slug: "films" } },
      "definition.slug",
    ],
  ])("refuses a body with %s", async (_, body, path) => {
    const { req, res, payload } = setup([]);
    await putEntity({ ...req, params: { slug: "books" }, body }, res);
    expect(res.statusCode).toBe(400);
    expect(res.body.errors[0].path).toBe(path);
    expect(payload.create).not.toHaveBeenCalled();
  });

  it("makes the slug from the name, but doesn't change a given one", async () => {
    const { req, res, payload } = setup([]);
    await createEntity(
      { ...req, body: { name: "Red Books", definition: { fields: [title] } } },
      res,
    );
    expect(res.statusCode).toBe(201);
    expect(payload.create.mock.calls[0][0].data).toMatchObject({
      slug: "red-books",
      name: "Red Books",
      _status: "published",
      jsonDefinition: { kind: "Custom" },
    });
    await createEntity(
      { ...req, body: { slug: "Red Books", definition: {} } },
      res,
    );
    expect(res.statusCode).toBe(400);
  });

  it("counts an extension's documents in the collection it extends", async () => {
    const extension = (fields: any[]) => ({
      extends: { collection: "users", fields },
      fields: [],
    });
    const { req, res, payload, countDocuments } = setup(
      [stored("badges", extension([{ name: "badge", type: "text" }]))],
      [],
      7,
    );
    await putEntity(
      {
        ...req,
        params: { slug: "badges" },
        body: { definition: extension([]) },
      },
      res,
    );
    expect(res.statusCode).toBe(409);
    expect(res.body.plan).toMatchObject({
      restartRequired: true,
      changes: [{ path: "extends:badge", affectedDocuments: 7 }],
    });
    expect(countDocuments).toHaveBeenCalledWith({
      badge: { $exists: true, $ne: null },
    });
    expect(payload.update).not.toHaveBeenCalled();
  });

  it("deletes an entity without documents, or an extension, without a confirmation", async () => {
    const empty = setup([stored("books")], [], 0);
    await deleteEntity({ ...empty.req, params: { slug: "books" } }, empty.res);
    expect(empty.res.statusCode).toBe(200);
    expect(empty.res.body).toEqual({
      slug: "books",
      deleted: true,
      restartRequired: true,
    });
    const extension = setup(
      [stored("badges", { extends: { collection: "users" } })],
      [],
      7,
    );
    await deleteEntity(
      { ...extension.req, params: { slug: "badges" } },
      extension.res,
    );
    expect(extension.res.statusCode).toBe(200);
  });

  it("reports convergence, also of a deleted entity", async () => {
    const books = stored("books");
    const hash = ToDefinitionVersion(books).hash;
    const instance = (id: string, definitions: any) => ({
      _id: id,
      startedAt: new Date(),
      definitions,
    });
    const run = async (docs: any[], instances: any[]) => {
      const { req, res } = setup(docs, instances);
      await getEntityStatus({ ...req, params: { slug: "books" } }, res);
      return res;
    };
    const half = await run(
      [books],
      [
        instance("a", { books: { hash, live: true } }),
        instance("b", { books: { hash: "old", live: true } }),
      ],
    );
    expect(half.body).toMatchObject({
      converged: false,
      applyStatus: "pending",
      instances: [
        { id: "a", current: true },
        { id: "b", current: false },
      ],
    });
    expect(
      (await run([books], [instance("a", { books: { hash, live: true } })]))
        .body.converged,
    ).toBe(true);
    expect(
      (await run([], [instance("a", { books: { hash, live: false } })])).body,
    ).toMatchObject({ deleted: true, applyStatus: "pendingRestart" });
    expect((await run([], [instance("a", {})])).statusCode).toBe(404);
  });
});
