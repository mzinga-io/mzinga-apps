import type { Payload } from "mzinga";
import { webHookRegistry } from "../hooks/WebHooks";
import { WebHooksSync } from "../hooks/WebHooksSync";
import { MZingaLogger } from "../utils/MZingaLogger";
import { FlowSync, SyncSettingsFromEnv } from "./FlowSync";
import { KestraClient } from "./KestraClient";
import { ArePipelinesEnabled, PIPELINES_SLUG } from "./PipelineModel";
import type { Pipeline } from "./PipelineModel";

export type PipelinesService = { Stop(): Promise<void> };

/**
 * Pipelines (KI1): every process records their events; the ones that deliver
 * (`sync`) also keep Kestra's flows up to date. Null when they are off.
 */
export const StartPipelines = async (
  payload: Payload,
  env: Record<string, unknown>,
  { sync }: { sync: boolean },
): Promise<PipelinesService | null> => {
  if (!ArePipelinesEnabled(env)) {
    return null;
  }
  const events = new WebHooksSync(webHookRegistry, {
    collection: PIPELINES_SLUG,
    apply: (registry, docs) => registry.SetPipelines(docs as Pipeline[]),
  });
  await events.Start(payload);
  let flows: FlowSync | null = null;
  if (sync) {
    const client = KestraClient.FromEnv(env);
    const settings = SyncSettingsFromEnv(env);
    if (client && settings.mzingaUrl && settings.apiKey) {
      flows = new FlowSync(payload, client, settings);
      flows.Start();
    } else {
      MZingaLogger.Instance?.warn(
        "[PIPELINES] Pipelines can be defined but don't run: MZINGA_KESTRA_URL, _USERNAME, _PASSWORD, _API_KEY and _CALLBACK_URL come from the Helm chart, with kestra.enabled.",
      );
    }
  }
  return {
    async Stop() {
      await Promise.all([events.Stop(), flows?.Stop()]);
    },
  };
};
