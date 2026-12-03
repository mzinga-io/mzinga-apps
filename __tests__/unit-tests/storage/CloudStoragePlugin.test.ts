import type { Config } from "mzinga/config";
import { CloudStoragePlugin } from "../../../src/storage/CloudStoragePlugin";

const baseConfig = () =>
  ({
    collections: [
      {
        slug: "files",
        fields: [],
        upload: { staticURL: "/uploads/files" },
        endpoints: [],
      },
      { slug: "media", fields: [], upload: { staticURL: "/uploads/media" } },
      { slug: "stories", fields: [] },
    ],
  }) as unknown as Config;

const s3Env = {
  STORAGE_PROVIDER: "s3",
  S3_BUCKET: "bucket",
  S3_REGION: "eu-west-1",
  S3_ACCESS_KEY_ID: "id",
  S3_SECRET_ACCESS_KEY: "secret",
  TENANT: "acme",
};

const bySlug = (config: Config, slug: string) =>
  config.collections.find((c) => c.slug === slug) as any;

describe("storage", () => {
  describe("CloudStoragePlugin.Get", () => {
    it("leaves collections unchanged for local storage", () => {
      const incoming = baseConfig();
      const config = CloudStoragePlugin.Get({})(incoming) as Config;
      expect(config.collections).toBe(incoming.collections);
      expect(typeof config.admin.webpack).toBe("function");
    });

    it("moves every upload collection to cloud storage by default", () => {
      const config = CloudStoragePlugin.Get(s3Env)(baseConfig()) as Config;

      for (const slug of ["files", "media"]) {
        const collection = bySlug(config, slug);
        expect(collection.upload.disableLocalStorage).toBe(true);
        expect(collection.upload.handlers).toHaveLength(1);
        expect(collection.endpoints.map((e) => e.path)).toEqual([
          "/:id/signed-url",
        ]);
        expect(
          collection.fields.find((f) => f.name === "prefix").defaultValue,
        ).toBe(`acme/${slug}`);
      }
      expect(bySlug(config, "stories").upload).toBeUndefined();
      expect(bySlug(config, "stories").endpoints).toBeUndefined();
    });

    it("limits storage to STORAGE_COLLECTIONS and ignores unknown slugs", () => {
      const config = CloudStoragePlugin.Get({
        ...s3Env,
        STORAGE_COLLECTIONS: "files,stories,missing",
      })(baseConfig()) as Config;

      expect(bySlug(config, "files").upload.disableLocalStorage).toBe(true);
      expect(
        bySlug(config, "media").upload.disableLocalStorage,
      ).toBeUndefined();
      expect(bySlug(config, "stories").upload).toBeUndefined();
    });

    it("does not add the signed URL endpoint when signed URLs are disabled", () => {
      const config = CloudStoragePlugin.Get({
        ...s3Env,
        STORAGE_SIGNED_URLS_ENABLED: "false",
      })(baseConfig()) as Config;

      expect(bySlug(config, "files").upload.disableLocalStorage).toBe(true);
      expect(bySlug(config, "files").endpoints).toEqual([]);
    });

    it("builds Azure and GCS adapters, including DefaultAzureCredential", () => {
      for (const env of [
        {
          STORAGE_PROVIDER: "azure",
          AZURE_STORAGE_CONTAINER_NAME: "c",
          AZURE_STORAGE_ACCOUNT_NAME: "acct",
          AZURE_STORAGE_USE_DEFAULT_CREDENTIAL: "true",
        },
        {
          STORAGE_PROVIDER: "gcs",
          GCS_BUCKET: "b",
          GCS_ENDPOINT: "http://localhost:4443",
        },
      ]) {
        const config = CloudStoragePlugin.Get(env)(baseConfig()) as Config;
        expect(bySlug(config, "files").upload.disableLocalStorage).toBe(true);
        expect(bySlug(config, "files").endpoints.map((e) => e.path)).toEqual([
          "/:id/signed-url",
        ]);
      }
    });

    it("fails at startup on invalid configuration", () => {
      expect(() => CloudStoragePlugin.Get({ STORAGE_PROVIDER: "s3" })).toThrow(
        /S3_BUCKET is required/,
      );
    });
  });
});
