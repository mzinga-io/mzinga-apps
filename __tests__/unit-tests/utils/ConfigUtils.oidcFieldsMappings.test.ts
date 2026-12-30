import { ConfigUtils } from "../../../src/utils";

// The other plugins aren't under test.
jest.mock("@mzinga/plugin-form-builder", () => ({
  __esModule: true,
  default: () => (config: any) => config,
}));
jest.mock("@mzinga/plugin-seo", () => ({
  __esModule: true,
  default: () => (config: any) => config,
}));
jest.mock("@mzinga/plugin-export-collections", () => ({
  __esModule: true,
  default: () => (config: any) => config,
  exportCollectionsPlugin: () => (config: any) => config,
}));

const mockPlugin = jest.fn();
jest.mock("@mzinga/plugin-oidc", () => ({
  ...jest.requireActual("@mzinga/plugin-oidc"),
  OIDCStrategyPlugin: (options: any) => {
    mockPlugin(options);
    return (config: any) => config;
  },
}));

const optionsWith = async (env: Record<string, string>) => {
  mockPlugin.mockClear();
  await new ConfigUtils([], { Env: env }).GetEnabledPlugins([]);
  expect(mockPlugin).toHaveBeenCalledTimes(1);
  return mockPlugin.mock.calls[0][0];
};

describe("ConfigUtils OIDC profile fields", () => {
  it.each([{}, { OIDC_FIELDS_MAPPINGS: " " }])(
    "copies first and last name by default (%j)",
    async (env) => {
      expect((await optionsWith(env)).fieldsMappings).toEqual([
        { from: "given_name", to: "firstName" },
        { from: "family_name", to: "lastName" },
      ]);
    },
  );

  it("leaves OIDC_FIELDS_MAPPINGS to the plugin", async () => {
    const options = await optionsWith({
      OIDC_FIELDS_MAPPINGS: '[{"from":"nickname","to":"firstName"}]',
    });
    expect(options.fieldsMappings).toBeUndefined();
  });
});
