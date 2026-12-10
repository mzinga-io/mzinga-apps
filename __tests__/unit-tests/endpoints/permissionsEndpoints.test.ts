import {
  getPermissions,
  permissionsEndpoints,
} from "../../../src/endpoints/permissionsEndpoints";
import { PermissionsMatrix } from "../../../src/utils/PermissionsMatrix";

const response = () => {
  const res: any = {};
  res.set = jest.fn(() => res);
  res.status = jest.fn(() => res);
  res.json = jest.fn(() => res);
  return res;
};

const request = (user: any, query: any = {}) =>
  ({
    user,
    query,
    payload: {
      collections: { stories: {} },
      logger: { error: jest.fn() },
    },
  }) as any;

describe("endpoints", () => {
  describe("permissions", () => {
    afterEach(() => jest.restoreAllMocks());

    it("is GET /admin/permissions", () => {
      expect(permissionsEndpoints).toEqual([
        expect.objectContaining({ path: "/admin/permissions", method: "get" }),
      ]);
    });

    it("refuses anonymous callers and non-admins", async () => {
      const compute = jest.spyOn(PermissionsMatrix, "Compute");
      const anonymous = response();
      await getPermissions(request(undefined), anonymous);
      expect(anonymous.status).toHaveBeenCalledWith(401);
      const editor = response();
      await getPermissions(request({ roles: ["editor"] }), editor);
      expect(editor.status).toHaveBeenCalledWith(403);
      expect(compute).not.toHaveBeenCalled();
    });

    it("validates the role and collection filters", async () => {
      const badRole = response();
      await getPermissions(request({ roles: ["admin"] }, { role: "Bad Role" }), badRole);
      expect(badRole.status).toHaveBeenCalledWith(400);
      const badCollection = response();
      await getPermissions(request({ roles: ["admin"] }, { collection: "nope" }), badCollection);
      expect(badCollection.status).toHaveBeenCalledWith(404);
    });

    it("returns the matrix to admins, users or API clients, without caching", async () => {
      const matrix = { roles: [], collections: [] } as any;
      const compute = jest.spyOn(PermissionsMatrix, "Compute").mockResolvedValue(matrix);
      const res = response();
      await getPermissions(
        request({ collection: "api-clients", roles: ["admin"] }, { role: "editor", collection: "stories" }),
        res,
      );
      // Only the options: the third argument is the environment.
      expect(compute.mock.calls[0][1]).toEqual({ role: "editor", collection: "stories", rules: [] });
      expect(res.set).toHaveBeenCalledWith("Cache-Control", "no-store");
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith(matrix);
    });

    it("answers 500 when the matrix fails", async () => {
      jest.spyOn(PermissionsMatrix, "Compute").mockRejectedValue(new Error("db down"));
      const req = request({ roles: ["admin"] });
      const res = response();
      await getPermissions(req, res);
      expect(res.status).toHaveBeenCalledWith(500);
      expect(req.payload.logger.error).toHaveBeenCalled();
    });
  });
});
