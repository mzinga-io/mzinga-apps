import { describe, expect, it, jest } from "@jest/globals";
import {
  AUDIT_ACTION_CONTEXT,
  AUDIT_DETAILS_CONTEXT,
} from "../../../src/audit/AuditLog";
import {
  listDeletedEntities,
  restoreEntity,
} from "../../../src/management/entitiesEndpoints";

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
