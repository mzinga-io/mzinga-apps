import { afterEach, describe, expect, it, jest } from "@jest/globals";
import { ToCollectionConfig } from "../../../src/customizations/DefinitionConfig";
import { ValidateDefinition } from "../../../src/customizations/ValidateDefinition";
import { ExtensionEntity } from "../../../src/statics/custom-entities";
import { ConfigUtils } from "../../../src/utils";
import { RolesRegistry } from "../../../src/utils/RolesRegistry";

const collection = (): any => ({
  slug: "tags",
  admin: { group: "Content" },
  access: { read: () => true },
  fields: [{ name: "name", type: "text" }],
});
const extension = (): any => {
  const definition = JSON.parse(JSON.stringify(ExtensionEntity));
  definition.extends.collection = "tags";
  definition.extends.admin = { hidden: "({ user }) => !user" };
  return definition;
};

describe("extension of a collection", () => {
  afterEach(() => jest.restoreAllMocks());

  it("doesn't change the running collection when it is only checked", async () => {
    jest.spyOn(RolesRegistry, "Refresh").mockResolvedValue(undefined);
    const running = collection();
    const before = { ...running };
    const json = extension();
    await ValidateDefinition(
      {
        payload: {
          collections: {},
          config: { collections: [running] },
          find: async () => ({ docs: [] }),
        },
      } as any,
      { name: "Tags extension", jsonDefinition: { json } },
    );
    expect(running).toEqual(before);
    expect(running.access.read({ req: {} })).toBe(true);
    expect(running.fields).toHaveLength(1);
    // What is saved is what was sent, with the slug.
    expect(json).toEqual({ ...extension(), slug: "tags-extension" });
  });

  it("adds fields, access and `admin.hidden` when it is loaded", () => {
    const config: any = { collections: [collection()] };
    new ConfigUtils([], { Env: {} } as any).TransformCollection(
      config,
      ToCollectionConfig(extension(), "tags-extension") as any,
    );
    const [extended] = config.collections;
    expect(extended.fields).toHaveLength(2);
    expect(extended.access.read({ req: {} })).toBe(false);
    expect(extended.admin.hidden({ user: undefined })).toBe(true);
    expect(extended.admin.group).toBe("Content");
  });
});
