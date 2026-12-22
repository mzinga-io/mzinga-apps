import { RolesRegistry } from "../../../src/utils/RolesRegistry";
import { RolesUtils } from "../../../src/utils/RolesUtils";

describe("utils", () => {
  describe("RolesUtils", () => {
    describe("GetUsedRoles", () => {
      it("returns the roles of accessByRoles and extends, once each", () => {
        expect(
          RolesUtils.GetUsedRoles({
            accessByRoles: { read: ["editor", "finance"], update: ["editor"] },
            extends: { accessByRoles: { delete: ["finance", "auditor"] } },
          }),
        ).toEqual(["editor", "finance", "auditor"]);
      });
      it("returns an empty list without definition or rules", () => {
        expect(RolesUtils.GetUsedRoles(undefined)).toEqual([]);
        expect(RolesUtils.GetUsedRoles({ slug: "articles" })).toEqual([]);
      });
    });

    describe("FilterKnownRoles", () => {
      const originalEnv = { ...process.env };
      const admin = { id: "u1", roles: ["admin"] };

      afterEach(() => {
        process.env = { ...originalEnv };
        RolesRegistry.SetCustomRoles([]);
      });

      it("ignores PAYLOAD_PUBLIC_ADDITIONAL_ROLES: only the roles collection counts", () => {
        process.env.PAYLOAD_PUBLIC_ADDITIONAL_ROLES = "owners";
        const hook = RolesUtils.FilterKnownRoles as any;
        expect(() => hook({ value: ["owners"], req: { user: admin } })).toThrow(
          "Unknown role(s): owners.",
        );
        RolesRegistry.SetCustomRoles([{ id: "owners" }]);
        expect(hook({ value: ["owners"], req: { user: admin } })).toEqual([
          "owners",
        ]);
      });
    });
  });
});
