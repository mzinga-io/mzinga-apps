import { describe, expect, it, jest } from "@jest/globals";

const load = jest.fn<() => Promise<unknown[]>>();
jest.mock("../../../src/customizations/ServerCustomCollections", () => ({
  LoadCustomCollections: () => load(),
}));
jest.mock("../../../src/utils/MZingaLogger", () => ({
  MZingaLogger: { Instance: { error: jest.fn(), warn: jest.fn() } },
}));

import { customCollectionsEndpoints } from "../../../src/endpoints/customCollectionsEndpoints";

const call = async (user: unknown) => {
  const res: any = {
    headers: {} as Record<string, string>,
    status(code: number) {
      res.statusCode = code;
      return res;
    },
    json(body: unknown) {
      res.body = body;
      return res;
    },
    set(name: string, value: string) {
      res.headers[name] = value;
      return res;
    },
  };
  await (customCollectionsEndpoints[0].handler as any)(
    { user },
    res,
    jest.fn(),
  );
  return res;
};

describe("GET /api/admin/custom-collections", () => {
  it("is registered under /api/admin", () => {
    expect(
      customCollectionsEndpoints.map((e) => `${e.method} ${e.path}`),
    ).toEqual(["get /admin/custom-collections"]);
  });

  it("answers 401 without a logged-in user", async () => {
    load.mockResolvedValue([{ slug: "books" }]);
    const res = await call(undefined);
    expect(res.statusCode).toBe(401);
    expect(load).not.toHaveBeenCalled();
  });

  it("returns the custom entity configs to logged-in users, not cached", async () => {
    load.mockResolvedValue([{ slug: "books" }]);
    const res = await call({
      id: "u1",
      collection: "users",
      roles: ["editor"],
    });
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual([{ slug: "books" }]);
    expect(res.headers["Cache-Control"]).toBe("no-store");
  });

  it("answers 503 when the database can't be read", async () => {
    load.mockRejectedValue(new Error("connection refused"));
    const res = await call({ id: "u1" });
    expect(res.statusCode).toBe(503);
  });
});
