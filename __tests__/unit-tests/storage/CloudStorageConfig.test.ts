import { CloudStorageConfig } from "../../../src/storage/CloudStorageConfig";

const FAKE_KEY = Buffer.from("not-a-real-key").toString("base64");

describe("storage", () => {
  describe("CloudStorageConfig.Parse", () => {
    it("defaults to local storage", () => {
      expect(CloudStorageConfig.Parse({})).toEqual({ provider: "local" });
      expect(CloudStorageConfig.Parse({ STORAGE_PROVIDER: "local" })).toEqual({
        provider: "local",
      });
    });

    it("rejects unknown providers", () => {
      expect(() =>
        CloudStorageConfig.Parse({ STORAGE_PROVIDER: "ftp" }),
      ).toThrow(/STORAGE_PROVIDER must be one of local, s3, azure, gcs/);
    });

    describe("common settings", () => {
      const s3 = {
        STORAGE_PROVIDER: "s3",
        S3_BUCKET: "b",
        S3_REGION: "eu-west-1",
      };

      it("uses defaults: all upload collections, TENANT prefix, signed URLs on", () => {
        const settings = CloudStorageConfig.Parse({ ...s3, TENANT: "acme" });
        expect(settings).toMatchObject({
          provider: "s3",
          collections: undefined,
          prefix: "acme",
          signedURLs: { expiresIn: 900, maxExpiresIn: 3600 },
        });
      });

      it("reads collections, prefix and signed URL lifetimes", () => {
        const settings = CloudStorageConfig.Parse({
          ...s3,
          TENANT: "acme",
          STORAGE_COLLECTIONS: " files, media ,",
          STORAGE_PREFIX: "/shared/acme/",
          STORAGE_SIGNED_URL_EXPIRES_SECONDS: "60",
          STORAGE_SIGNED_URL_MAX_EXPIRES_SECONDS: "120",
        });
        expect(settings).toMatchObject({
          collections: ["files", "media"],
          prefix: "shared/acme",
          signedURLs: { expiresIn: 60, maxExpiresIn: 120 },
        });
      });

      it("lowers the default lifetime to a smaller maximum", () => {
        expect(
          CloudStorageConfig.Parse({
            ...s3,
            STORAGE_SIGNED_URL_MAX_EXPIRES_SECONDS: "300",
          }),
        ).toMatchObject({ signedURLs: { expiresIn: 300, maxExpiresIn: 300 } });
      });

      it("can disable signed URLs", () => {
        expect(
          CloudStorageConfig.Parse({
            ...s3,
            STORAGE_SIGNED_URLS_ENABLED: "false",
          }),
        ).toMatchObject({ signedURLs: false });
      });

      it.each([
        [{ STORAGE_SIGNED_URL_EXPIRES_SECONDS: "0" }, /between 1 and 604800/],
        [{ STORAGE_SIGNED_URL_EXPIRES_SECONDS: "abc" }, /between 1 and 604800/],
        [
          { STORAGE_SIGNED_URL_MAX_EXPIRES_SECONDS: "604801" },
          /between 1 and 604800/,
        ],
        [
          {
            STORAGE_SIGNED_URL_EXPIRES_SECONDS: "7200",
            STORAGE_SIGNED_URL_MAX_EXPIRES_SECONDS: "3600",
          },
          /cannot be greater than/,
        ],
        [{ STORAGE_SIGNED_URLS_ENABLED: "yes" }, /must be "true" or "false"/],
      ])("rejects invalid %p", (extra, message) => {
        expect(() => CloudStorageConfig.Parse({ ...s3, ...extra })).toThrow(
          message,
        );
      });
    });

    describe("s3", () => {
      it("requires a bucket and a region", () => {
        expect(() =>
          CloudStorageConfig.Parse({ STORAGE_PROVIDER: "s3", S3_REGION: "x" }),
        ).toThrow(/S3_BUCKET is required/);
        expect(() =>
          CloudStorageConfig.Parse({ STORAGE_PROVIDER: "s3", S3_BUCKET: "b" }),
        ).toThrow(/S3_REGION/);
      });

      it("falls back to AWS_REGION and the default credential chain", () => {
        const settings = CloudStorageConfig.Parse({
          STORAGE_PROVIDER: "s3",
          S3_BUCKET: "b",
          AWS_REGION: "us-east-2",
        }) as any;
        expect(settings.s3).toEqual({
          bucket: "b",
          region: "us-east-2",
          endpoint: undefined,
          forcePathStyle: false,
        });
      });

      it("reads static credentials and a custom endpoint", () => {
        expect(
          CloudStorageConfig.Parse({
            STORAGE_PROVIDER: "S3",
            S3_BUCKET: "b",
            S3_REGION: "us-east-1",
            S3_ENDPOINT: "http://minio:9000",
            S3_FORCE_PATH_STYLE: "true",
            S3_ACCESS_KEY_ID: "id",
            S3_SECRET_ACCESS_KEY: "secret",
          }),
        ).toMatchObject({
          provider: "s3",
          s3: {
            endpoint: "http://minio:9000",
            forcePathStyle: true,
            credentials: { accessKeyId: "id", secretAccessKey: "secret" },
          },
        });
      });

      it("rejects half-configured static credentials", () => {
        expect(() =>
          CloudStorageConfig.Parse({
            STORAGE_PROVIDER: "s3",
            S3_BUCKET: "b",
            S3_REGION: "x",
            S3_ACCESS_KEY_ID: "id",
          }),
        ).toThrow(/both S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY/);
      });
    });

    describe("azure", () => {
      it("requires a container and credentials", () => {
        expect(() =>
          CloudStorageConfig.Parse({
            STORAGE_PROVIDER: "azure",
            AZURE_STORAGE_CONNECTION_STRING: "x",
          }),
        ).toThrow(/AZURE_STORAGE_CONTAINER_NAME is required/);
        expect(() =>
          CloudStorageConfig.Parse({
            STORAGE_PROVIDER: "azure",
            AZURE_STORAGE_CONTAINER_NAME: "c",
            AZURE_STORAGE_ACCOUNT_NAME: "acct",
          }),
        ).toThrow(
          /AZURE_STORAGE_CONNECTION_STRING, AZURE_STORAGE_ACCOUNT_NAME and AZURE_STORAGE_ACCOUNT_KEY, or AZURE_STORAGE_USE_DEFAULT_CREDENTIAL=true/,
        );
      });

      it("derives the base URL from a connection string", () => {
        expect(
          CloudStorageConfig.Parse({
            STORAGE_PROVIDER: "azure",
            AZURE_STORAGE_CONTAINER_NAME: "c",
            AZURE_STORAGE_CONNECTION_STRING: `DefaultEndpointsProtocol=https;AccountName=acct;AccountKey=${FAKE_KEY};EndpointSuffix=core.windows.net`,
          }),
        ).toMatchObject({
          azure: {
            containerName: "c",
            baseURL: "https://acct.blob.core.windows.net",
            allowContainerCreate: false,
          },
        });
      });

      it("uses BlobEndpoint from a connection string (Azurite)", () => {
        expect(
          CloudStorageConfig.Parse({
            STORAGE_PROVIDER: "azure",
            AZURE_STORAGE_CONTAINER_NAME: "c",
            AZURE_STORAGE_CONNECTION_STRING: `DefaultEndpointsProtocol=http;AccountName=devstoreaccount1;AccountKey=${FAKE_KEY};BlobEndpoint=http://127.0.0.1:10000/devstoreaccount1;`,
          }),
        ).toMatchObject({
          azure: { baseURL: "http://127.0.0.1:10000/devstoreaccount1" },
        });
      });

      it("builds a connection string from account name and key", () => {
        const settings = CloudStorageConfig.Parse({
          STORAGE_PROVIDER: "azure",
          AZURE_STORAGE_CONTAINER_NAME: "c",
          AZURE_STORAGE_ACCOUNT_NAME: "acct",
          AZURE_STORAGE_ACCOUNT_KEY: FAKE_KEY,
          AZURE_STORAGE_ALLOW_CONTAINER_CREATE: "true",
        });
        expect(settings).toMatchObject({
          azure: {
            baseURL: "https://acct.blob.core.windows.net",
            connectionString: `DefaultEndpointsProtocol=https;AccountName=acct;AccountKey=${FAKE_KEY};BlobEndpoint=https://acct.blob.core.windows.net;`,
            allowContainerCreate: true,
          },
        });
      });

      it("uses DefaultAzureCredential when asked, with the account name or URL", () => {
        expect(
          CloudStorageConfig.Parse({
            STORAGE_PROVIDER: "azure",
            AZURE_STORAGE_CONTAINER_NAME: "c",
            AZURE_STORAGE_ACCOUNT_NAME: "acct",
            AZURE_STORAGE_USE_DEFAULT_CREDENTIAL: "true",
          }),
        ).toEqual(
          expect.objectContaining({
            azure: {
              auth: "defaultCredential",
              containerName: "c",
              baseURL: "https://acct.blob.core.windows.net",
              allowContainerCreate: false,
            },
          }),
        );
        expect(
          CloudStorageConfig.Parse({
            STORAGE_PROVIDER: "azure",
            AZURE_STORAGE_CONTAINER_NAME: "c",
            AZURE_STORAGE_ACCOUNT_URL:
              "https://acct.privatelink.blob.core.windows.net/",
            AZURE_STORAGE_USE_DEFAULT_CREDENTIAL: "true",
          }),
        ).toMatchObject({
          azure: { baseURL: "https://acct.privatelink.blob.core.windows.net" },
        });
      });

      it("rejects ambiguous or incomplete default credential settings", () => {
        const base = {
          STORAGE_PROVIDER: "azure",
          AZURE_STORAGE_CONTAINER_NAME: "c",
          AZURE_STORAGE_USE_DEFAULT_CREDENTIAL: "true",
        };
        expect(() => CloudStorageConfig.Parse(base)).toThrow(
          /set AZURE_STORAGE_ACCOUNT_NAME or AZURE_STORAGE_ACCOUNT_URL/,
        );
        expect(() =>
          CloudStorageConfig.Parse({
            ...base,
            AZURE_STORAGE_ACCOUNT_NAME: "acct",
            AZURE_STORAGE_ACCOUNT_KEY: FAKE_KEY,
          }),
        ).toThrow(/cannot be combined/);
      });
    });

    describe("gcs", () => {
      it("requires a bucket", () => {
        expect(() =>
          CloudStorageConfig.Parse({ STORAGE_PROVIDER: "gcs" }),
        ).toThrow(/GCS_BUCKET is required/);
      });

      it("uses Application Default Credentials when no key is given", () => {
        expect(
          CloudStorageConfig.Parse({
            STORAGE_PROVIDER: "gcs",
            GCS_BUCKET: "b",
          }),
        ).toMatchObject({
          gcs: { bucket: "b", credentials: undefined, keyFilename: undefined },
        });
      });

      it("parses inline credentials without echoing invalid values", () => {
        expect(
          CloudStorageConfig.Parse({
            STORAGE_PROVIDER: "gcs",
            GCS_BUCKET: "b",
            GCS_PROJECT_ID: "p",
            GCS_CREDENTIALS: '{"client_email":"a@b","private_key":"k"}',
          }),
        ).toMatchObject({
          gcs: {
            projectId: "p",
            credentials: { client_email: "a@b", private_key: "k" },
          },
        });

        const secret = "-----BEGIN PRIVATE KEY----- not json";
        let message = "";
        try {
          CloudStorageConfig.Parse({
            STORAGE_PROVIDER: "gcs",
            GCS_BUCKET: "b",
            GCS_CREDENTIALS: secret,
          });
        } catch (e) {
          message = (e as Error).message;
        }
        expect(message).toMatch(/GCS_CREDENTIALS is not valid JSON/);
        expect(message).not.toContain(secret);
      });
    });
  });

  describe("CloudStorageConfig.GetCollectionPrefix", () => {
    it("joins the root prefix and slug", () => {
      expect(CloudStorageConfig.GetCollectionPrefix("acme", "files")).toBe(
        "acme/files",
      );
      expect(CloudStorageConfig.GetCollectionPrefix("/acme/", "files")).toBe(
        "acme/files",
      );
      expect(CloudStorageConfig.GetCollectionPrefix("", "files")).toBe("files");
    });
  });
});
