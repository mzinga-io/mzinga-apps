import { ConfigUtils } from "../../../src/utils";
import { MoveLegacyFieldOptions } from "../../../src/utils/LegacyFieldOptions";

// A 0.x definition: `allowCreate` at the top level of relationship fields.
const legacyDefinition = () =>
  ({
    slug: "project",
    fields: [
      { name: "title", type: "text" },
      {
        name: "Company",
        type: "relationship",
        relationTo: "company",
        allowCreate: true,
        required: true,
        hasMany: true,
      },
      {
        name: "Contract",
        type: "relationship",
        relationTo: "contract",
        allowCreate: false,
        admin: { position: "sidebar" },
      },
    ],
  }) as any;

describe("utils", () => {
  describe("MoveLegacyFieldOptions", () => {
    it("moves a top-level allowCreate under admin, keeping other admin options", () => {
      const [, company, contract] = MoveLegacyFieldOptions(
        legacyDefinition().fields,
      ) as any[];
      expect(company).not.toHaveProperty("allowCreate");
      expect(company.admin).toStrictEqual({ allowCreate: true });
      expect(contract).not.toHaveProperty("allowCreate");
      expect(contract.admin).toStrictEqual({
        position: "sidebar",
        allowCreate: false,
      });
    });

    it("keeps an admin.allowCreate already set", () => {
      const [field] = MoveLegacyFieldOptions([
        {
          name: "owner",
          type: "upload",
          relationTo: "media",
          allowCreate: true,
          admin: { allowCreate: false },
        },
      ]) as any[];
      expect(field).not.toHaveProperty("allowCreate");
      expect(field.admin).toStrictEqual({ allowCreate: false });
    });

    it("handles fields inside groups, arrays, rows, tabs and blocks", () => {
      const rel = () => ({
        name: "r",
        type: "relationship",
        relationTo: "company",
        allowCreate: true,
      });
      const [group, tabs, blocks] = MoveLegacyFieldOptions([
        { name: "g", type: "group", fields: [rel()] },
        { type: "tabs", tabs: [{ label: "A", fields: [rel()] }] },
        {
          name: "b",
          type: "blocks",
          blocks: [{ slug: "x", fields: [rel()] }],
        },
      ]) as any[];
      for (const field of [
        group.fields[0],
        tabs.tabs[0].fields[0],
        blocks.blocks[0].fields[0],
      ]) {
        expect(field).not.toHaveProperty("allowCreate");
        expect(field.admin).toStrictEqual({ allowCreate: true });
      }
    });

    it("leaves other field types and the input unchanged", () => {
      const fields: any[] = [
        { name: "t", type: "text", allowCreate: true },
        legacyDefinition().fields[1],
      ];
      const result = MoveLegacyFieldOptions(fields) as any[];
      expect(result[0]).toStrictEqual({
        name: "t",
        type: "text",
        allowCreate: true,
      });
      expect(fields[1]).toHaveProperty("allowCreate", true);
      expect(fields[1]).not.toHaveProperty("admin");
    });
  });

  describe("ConfigUtils.TransformCollection with a 0.x definition", () => {
    // Core 2.0 rejects a top-level allowCreate once the field is sanitized
    // ("does not match any of the allowed types"); admin.allowCreate is accepted.
    it("moves allowCreate under admin on custom entity fields", () => {
      const utils = new ConfigUtils([], {
        Env: { CUSTOM_ENTITIES_DEFAULT_ACCESS: "open" },
      });
      const definition = legacyDefinition();
      const result: any = utils.TransformCollection(
        { collections: [] } as any,
        definition,
      );
      const company = result.fields.find((f: any) => f.name === "Company");
      expect(company).not.toHaveProperty("allowCreate");
      expect(company.admin).toStrictEqual({ allowCreate: true });
      expect(definition.fields[1]).toHaveProperty("allowCreate", true);
    });
  });
});
