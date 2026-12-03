import { DefaultAzureCredential } from "@azure/identity";
import { cloudStorage } from "@mzinga/plugin-cloud-storage";
// The admin bundle aliases these entry points (and @azure/identity) to empty
// modules (see mzinga.config.ts), so the cloud SDKs never end up in the browser.
import { azureBlobStorageAdapter } from "@mzinga/plugin-cloud-storage/azure";
import { gcsAdapter } from "@mzinga/plugin-cloud-storage/gcs";
import { s3Adapter } from "@mzinga/plugin-cloud-storage/s3";
import type { Config } from "mzinga/config";
import type { Plugin } from "mzinga/dist/config/types";
import type { EnvConfig } from "../types";
import { MZingaLogger } from "../utils/MZingaLogger";
import {
  CloudStorageConfig,
  type CloudStorageSettings,
} from "./CloudStorageConfig";

export type CloudSettings = Exclude<
  CloudStorageSettings,
  { provider: "local" }
>;

const createAdapter = (settings: CloudSettings) => {
  switch (settings.provider) {
    case "s3":
      return s3Adapter({
        bucket: settings.s3.bucket,
        config: {
          region: settings.s3.region,
          forcePathStyle: settings.s3.forcePathStyle,
          ...(settings.s3.endpoint ? { endpoint: settings.s3.endpoint } : {}),
          ...(settings.s3.credentials
            ? { credentials: settings.s3.credentials }
            : {}),
        },
      });
    case "azure":
      return azureBlobStorageAdapter({
        allowContainerCreate: settings.azure.allowContainerCreate,
        baseURL: settings.azure.baseURL,
        ...(settings.azure.auth === "defaultCredential"
          ? {
              // With a credential, the plugin expects the account URL here.
              connectionString: settings.azure.baseURL,
              credential: new DefaultAzureCredential(),
            }
          : { connectionString: settings.azure.connectionString }),
        // Files stay private: they are served by the Mzinga API or by signed URLs.
        containerAccess: "private",
        containerName: settings.azure.containerName,
      });
    case "gcs":
      return gcsAdapter({
        bucket: settings.gcs.bucket,
        options: {
          ...(settings.gcs.projectId
            ? { projectId: settings.gcs.projectId }
            : {}),
          ...(settings.gcs.keyFilename
            ? { keyFilename: settings.gcs.keyFilename }
            : {}),
          ...(settings.gcs.credentials
            ? { credentials: settings.gcs.credentials }
            : {}),
          ...(settings.gcs.apiEndpoint
            ? { apiEndpoint: settings.gcs.apiEndpoint }
            : {}),
        },
      });
  }
};

/** Upload collections that go to cloud storage, honouring STORAGE_COLLECTIONS. */
const getTargetSlugs = (
  settings: CloudSettings,
  collections: Config["collections"] = [],
): { targetSlugs: string[]; unknown: string[] } => {
  const uploadSlugs = collections
    .filter((c) => Boolean(c.upload))
    .map((c) => c.slug);
  return {
    targetSlugs: settings.collections
      ? uploadSlugs.filter((slug) => settings.collections.includes(slug))
      : uploadSlugs,
    unknown: (settings.collections || []).filter(
      (slug) => !uploadSlugs.includes(slug),
    ),
  };
};

export const CloudStoragePlugin = {
  CreateAdapter: createAdapter,
  GetTargetSlugs: getTargetSlugs,
  /**
   * Always returns a plugin, even for local storage: plugin-cloud-storage has to run
   * on every build to set up its admin bundle aliases.
   */
  Get(env: EnvConfig): Plugin {
    const settings = CloudStorageConfig.Parse(env);

    if (settings.provider === "local") {
      return cloudStorage({ enabled: false, collections: {} });
    }

    const adapter = createAdapter(settings);

    return (incomingConfig: Config): Config => {
      const { targetSlugs, unknown } = getTargetSlugs(
        settings,
        incomingConfig.collections,
      );
      if (unknown.length) {
        MZingaLogger.Instance?.warn(
          `[STORAGE] Ignoring STORAGE_COLLECTIONS entries that are not enabled upload collections: ${unknown.join(", ")}`,
        );
      }

      MZingaLogger.Instance?.info(
        `[STORAGE] Using ${settings.provider} storage for: ${targetSlugs.join(", ") || "(none)"}. Signed URLs: ${settings.signedURLs ? "enabled" : "disabled"}.`,
      );

      const collections = Object.fromEntries(
        targetSlugs.map((slug) => [
          slug,
          {
            adapter,
            prefix: CloudStorageConfig.GetCollectionPrefix(
              settings.prefix,
              slug,
            ),
            signedURLs: settings.signedURLs || undefined,
          },
        ]),
      );

      return cloudStorage({ collections })(incomingConfig);
    };
  },
};
