import { ToCollectionConfig } from "../../../src/customizations/DefinitionConfig";
import { GetIngestionSettings } from "../../../src/ingestion/IngestionSettings";

describe("ToCollectionConfig", () => {
  const definition = {
    fields: [{ name: "issueKey", type: "text", required: true }],
    custom: { externalIdField: "issueKey", readModel: true },
  };

  it("keeps the custom settings of a definition", () => {
    const config = ToCollectionConfig(definition, "jira-issues");
    expect(config.custom).toEqual({
      externalIdField: "issueKey",
      readModel: true,
    });
  });

  it("gives a custom entity the bulk upsert settings", () => {
    const config = ToCollectionConfig(definition, "jira-issues") as any;
    expect(GetIngestionSettings(config)).toEqual({
      slug: "jira-issues",
      externalIdField: "issueKey",
      readModel: true,
    });
  });

  it("adds no custom key when the definition has none", () => {
    const config = ToCollectionConfig({ fields: [] }, "plain");
    expect(config).not.toHaveProperty("custom");
  });
});
