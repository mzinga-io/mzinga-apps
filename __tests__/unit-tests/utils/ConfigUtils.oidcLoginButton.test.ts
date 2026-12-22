import { OIDC_LOGIN_BUTTON_MARKER } from "@mzinga/plugin-oidc";
import { ConfigUtils } from "../../../src/utils";

// Only the OIDC plugins are under test: the others leave the config unchanged.
const identityPlugin = () => (config: any) => config;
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

// The backoffice image builds the admin panel without the tenant's settings:
// the login button must be in every build, and only once.
const loginButtons = (config: any) =>
  ["beforeLogin", "afterLogin"].flatMap((placement) =>
    (config.admin?.components?.[placement] || []).filter(
      (component: any) => component?.[OIDC_LOGIN_BUTTON_MARKER],
    ),
  );

const buildWith = async (env: Record<string, string>) => {
  const utils = new ConfigUtils([], { Env: env });
  const plugins = await utils.GetEnabledPlugins([]);
  let config: any = {
    admin: { user: "users" },
    collections: [{ slug: "users", auth: true, fields: [] }],
  };
  for (const plugin of plugins) {
    config = await (typeof plugin === "function" ? plugin : identityPlugin())(
      config,
    );
  }
  return config;
};

describe("utils", () => {
  describe("ConfigUtils OIDC login button", () => {
    const OLD_ENV = process.env;
    beforeEach(() => {
      process.env = { ...OLD_ENV };
      for (const name of Object.keys(process.env)) {
        if (/ZITADEL|OIDC/.test(name)) delete process.env[name];
      }
    });
    afterAll(() => {
      process.env = OLD_ENV;
    });

    it("adds the button when single sign-on isn't configured at build time", async () => {
      const config = await buildWith({});
      expect(loginButtons(config)).toHaveLength(1);
      const users = config.collections.find((c: any) => c.slug === "users");
      expect(users.auth.strategies).toBeUndefined();
    });

    it("adds one button when single sign-on is configured", async () => {
      const env = {
        PAYLOAD_PUBLIC_ENABLE_ZITADEL_PLUGIN: "1",
        PAYLOAD_PUBLIC_ZITADEL_CLIENT_ID: "123",
        PAYLOAD_PUBLIC_ZITADEL_REDIRECT_URI:
          "https://admin.example.test/zitadel/redirect",
      };
      Object.assign(process.env, env);
      const config = await buildWith(env);
      expect(loginButtons(config)).toHaveLength(1);
      const users = config.collections.find((c: any) => c.slug === "users");
      expect(users.auth.strategies.map((s: any) => s.name)).toContain("oidc");
    });
  });
});
