import type { DeliveryResult } from "../events/outbox/OutboxRelay";
import type {
  OutboxDestination,
  OutboxRecord,
} from "../events/outbox/OutboxStore";
import { PipelineEvents, webHookRegistry } from "../hooks/WebHooks";
import { KestraClient, KestraError } from "./KestraClient";
import type { Pipeline } from "./PipelineModel";

export type PipelineLookup = {
  /** False until the pipelines have been loaded once. */
  HasPipelines(): boolean;
  GetPipeline(id: string): Pipeline | undefined;
};

const MIN_DELAY_MS = 5_000;
const MAX_DELAY_MS = 5 * 60_000;

/** Kestra understood the request and will never accept it. */
const REFUSED = [400, 413, 422];

/** Events that wait longer are tried less often: they are all due when Kestra is down. */
export const WaitFor = (createdAt: Date, now: Date): number =>
  Math.min(
    MAX_DELAY_MS,
    Math.max(MIN_DELAY_MS, (now.getTime() - new Date(createdAt).getTime()) / 4),
  );

/**
 * Starts a run for an event. An event waits, without using up its attempts,
 * while Kestra is down or doesn't have the pipeline yet (or no longer, because
 * it has an error to correct). It is dropped when the pipeline is disabled,
 * deleted or no longer starts on that event.
 */
export const StartPipeline = async (
  record: OutboxRecord,
  destination: OutboxDestination,
  env: Record<string, unknown>,
  fetchFn: typeof fetch = fetch,
  pipelines: PipelineLookup = webHookRegistry,
  now: Date = new Date(),
): Promise<DeliveryResult> => {
  const wait = (error: string): DeliveryResult => ({
    ok: false,
    error,
    attempted: false,
    retryAfterMs: WaitFor(record.createdAt, now),
  });
  const client = KestraClient.FromEnv(env, fetchFn);
  if (!client) {
    return wait("Kestra isn't set up");
  }
  if (!pipelines.HasPipelines()) {
    return wait("Pipelines not loaded yet");
  }
  const pipeline = pipelines.GetPipeline(destination.subscriptionId);
  if (
    !pipeline ||
    !PipelineEvents(pipeline).some(({ key }) => key === record.type)
  ) {
    return {
      ok: false,
      cancelled: true,
      error: "Pipeline disabled, deleted or changed",
    };
  }
  try {
    await client.Start(pipeline.id, record.v2Body, record.eventId);
    return { ok: true };
  } catch (error) {
    const { message, status } = error as KestraError;
    return REFUSED.includes(status)
      ? { ok: false, error: message, statusCode: status }
      : wait(message);
  }
};
