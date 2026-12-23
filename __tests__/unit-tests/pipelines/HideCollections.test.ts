import { IsOnlyPipelinesAdmin } from "../../../src/utils/AccessUtils";
import { ConfigUtils } from "../../../src/utils/ConfigUtils";

describe("the menu of who only manages pipelines", () => {
  const hiddenFor = (roles: string[], hidden?: unknown) => {
    const collections: any[] = [
      { slug: "stories", admin: { group: "Data", hidden } },
      { slug: "pipelines" },
      { slug: "pipeline-credentials" },
    ];
    ConfigUtils.prototype.HideFromPipelinesAdmins(collections);
    expect(collections[0].admin.group).toBe("Data");
    return collections
      .filter((c) => c.admin?.hidden?.({ user: { roles } }))
      .map((c) => c.slug);
  };

  it("has pipelines and credentials only", () => {
    expect(hiddenFor(["pipelines-admin"])).toEqual(["stories"]);
    expect(hiddenFor(["pipelines-admin", "editor"])).toEqual([]);
    expect(hiddenFor(["admin"])).toEqual([]);
  });

  it("keeps what a collection hides itself", () => {
    expect(hiddenFor(["admin"], true)).toEqual(["stories"]);
    expect(hiddenFor(["admin"], () => true)).toEqual(["stories"]);
  });

  it.each([undefined, null, {}, { roles: [] }])("isn't for %j", (user) => {
    expect(IsOnlyPipelinesAdmin(user)).toBe(false);
  });
});
