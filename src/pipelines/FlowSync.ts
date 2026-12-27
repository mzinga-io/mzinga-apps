import { createHash, randomBytes } from "crypto";
import { hostname } from "os";
import type { Payload } from "mzinga";
import { MZingaLogger } from "../utils/MZingaLogger";
import { PIPELINE_CREDENTIALS_SLUG } from "./CredentialModel";
import type { CredentialDoc } from "./CredentialModel";
import {
  CleanupFlow,
  FLOW_NAMESPACE,
  GenerateFlow,
  PreviewFlow,
  SYSTEM_NAMESPACE,
} from "./FlowGenerator";
import type { Flow } from "./FlowGenerator";
import { EnsureKestraApiClient } from "./KestraApiClient";
import { KestraClient } from "./KestraClient";
import { PIPELINES_SLUG } from "./PipelineModel";
import type { Pipeline } from "./PipelineModel";
import { FlowStateId, PipelineState } from "./PipelineState";
import type { FlowState, KestraState } from "./PipelineState";

type Env = Record<string, unknown>;

const INTERVAL_MS = 30_000;
const DEBOUNCE_MS = 500;
/** Longer than a round can take, so two processes never send at once. */
const LEASE_MS = 90_000;
/** Sends everything again, in case something changed the flows in Kestra. */
const REPEAT_MS = 5 * 60_000;
const DEFAULT_RETENTION_DAYS = 30;

/**
 * Kestra's realtime triggers hold a worker thread as long as they listen, two
 * while a flow changes. With every thread taken, no run would continue.
 */
const THREADS_PER_LISTENER = 2;
const THREADS_FOR_RUNS = 8;

export type SyncSettings = {
  mzingaUrl: string;
  apiKey: string;
  retentionDays: number;
  /** Pipelines that may listen to a queue or topic; undefined: not known. */
  maxListeners?: number;
};

const text = (value: unknown) => String(value ?? "").trim();

export const SyncSettingsFromEnv = (env: Env): SyncSettings => {
  const days = Number(text(env.MZINGA_KESTRA_RETENTION_DAYS));
  const threads = Number(text(env.MZINGA_KESTRA_WORKER_THREADS));
  return {
    mzingaUrl: text(env.MZINGA_KESTRA_CALLBACK_URL).replace(/\/+$/, ""),
    apiKey: text(env.MZINGA_KESTRA_API_KEY),
    retentionDays:
      Number.isInteger(days) && days > 0 ? days : DEFAULT_RETENTION_DAYS,
    ...(Number.isInteger(threads) && threads > 0
      ? {
          maxListeners: Math.max(
            0,
            Math.floor((threads - THREADS_FOR_RUNS) / THREADS_PER_LISTENER),
          ),
        }
      : {}),
  };
};

const listens = (pipeline: Pipeline): boolean =>
  pipeline.enabled === true &&
  ["amqp", "kafka"].includes(pipeline.trigger?.type);

const version = (pipeline: Pipeline): string =>
  new Date((pipeline as { updatedAt?: string }).updatedAt || 0).toISOString();

const messageOf = (error: unknown): string =>
  String((error as Error)?.message ?? error).slice(0, 1000);

type Round = { flows: Flow[]; states: FlowState[] };

/** The flows of the pipelines, and what is wrong with the others. */
export const BuildFlows = (
  pipelines: Pipeline[],
  credentials: CredentialDoc[],
  settings: SyncSettings,
): Round => {
  const byName = new Map(credentials.map((c) => [c.name, c]));
  const flows: Flow[] = [];
  const states: FlowState[] = [];
  let listeners = 0;
  for (const pipeline of pipelines) {
    const state = {
      _id: FlowStateId(pipeline.id),
      kind: "flow" as const,
      version: version(pipeline),
    };
    try {
      if (listens(pipeline) && ++listeners > settings.maxListeners) {
        throw new Error(
          `At most ${settings.maxListeners} enabled pipelines can start from a queue or topic. Disable one, or raise kestra.workerThreads in the Helm chart.`,
        );
      }
      flows.push(
        GenerateFlow(pipeline, byName, { mzingaUrl: settings.mzingaUrl }),
      );
      states.push({
        ...state,
        status: pipeline.enabled === true ? "active" : "disabled",
      });
    } catch (error) {
      states.push({ ...state, status: "error", message: messageOf(error) });
    }
  }
  return { flows, states };
};

/**
 * Keeps the flows in Kestra equal to the pipelines (KI2). Every process checks,
 * the one with the lease sends. A pipeline with an error is left out, so
 * Kestra stops running it, and the others go on.
 */
export class FlowSync {
  private readonly owner = `${hostname()}:${process.pid}:${randomBytes(4).toString("hex")}`;
  private timer: NodeJS.Timeout | null = null;
  private debounce: NodeJS.Timeout | null = null;
  private round: Promise<void> | null = null;
  private again = false;
  private stopped = true;
  private streams: { close(): Promise<unknown> }[] = [];
  private failure = "";

  constructor(
    private readonly payload: Payload,
    private readonly client: KestraClient,
    private readonly settings: SyncSettings,
    private readonly state: PipelineState = PipelineState.Of(payload),
    private readonly now: () => Date = () => new Date(),
  ) {}

  Start(): void {
    this.stopped = false;
    this.timer = setInterval(() => void this.Run(), INTERVAL_MS);
    this.timer.unref?.();
    this.Watch();
    void this.Run();
  }

  async Stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    if (this.debounce) clearTimeout(this.debounce);
    await Promise.all(
      this.streams.map((stream) => stream.close().catch(() => undefined)),
    );
    await this.round;
    await this.state.ReleaseLease(this.owner).catch(() => undefined);
  }

  /** Several changes close together cause one round. */
  Wake(): void {
    if (this.stopped) return;
    if (this.debounce) clearTimeout(this.debounce);
    this.debounce = setTimeout(() => void this.Run(), DEBOUNCE_MS);
    this.debounce.unref?.();
  }

  /** Never throws. A call during a round makes one more round follow. */
  async Run(): Promise<void> {
    if (this.round) {
      this.again = true;
      return this.round;
    }
    this.round = (async () => {
      do {
        this.again = false;
        try {
          await this.RunOnce();
        } catch (error) {
          MZingaLogger.Instance?.error(
            `[PIPELINES] Sync failed: ${messageOf(error)}`,
          );
        }
      } while (this.again && !this.stopped);
    })();
    try {
      await this.round;
    } finally {
      this.round = null;
    }
  }

  async RunOnce(): Promise<void> {
    if (!(await this.state.TakeLease(this.owner, LEASE_MS, this.now()))) {
      return;
    }
    const current = await this.state.All();
    const kestra: Partial<KestraState> = current.get("kestra") || {};
    const result: Partial<KestraState> = {};
    try {
      Object.assign(
        result,
        await EnsureKestraApiClient(
          this.payload,
          this.settings.apiKey,
          kestra,
          this.now(),
        ),
      );
      Object.assign(result, await this.Send(kestra, current));
      this.Report("");
      await this.state.SaveKestra({
        ...result,
        ok: true,
        message: undefined,
        checkedAt: this.now(),
      });
    } catch (error) {
      const message = messageOf(error);
      this.Report(message);
      await this.state.SaveKestra({
        ...result,
        ok: false,
        message,
        checkedAt: this.now(),
      });
    }
  }

  private async Send(
    kestra: Partial<KestraState>,
    current: Map<string, any>,
  ): Promise<Partial<KestraState>> {
    const [pipelines, credentials] = await Promise.all([
      this.Load<Pipeline>(PIPELINES_SLUG),
      this.Load<CredentialDoc>(PIPELINE_CREDENTIALS_SLUG),
    ]);
    const { flows, states } = BuildFlows(pipelines, credentials, this.settings);
    const cleanup = CleanupFlow(this.settings.retentionDays);
    const system = [cleanup, PreviewFlow()];
    const applied = createHash("sha256")
      .update(JSON.stringify([flows, system]))
      .digest("hex");
    const isRecent =
      this.now().getTime() - new Date(kestra.appliedAt || 0).getTime() <
      REPEAT_MS;
    // Without its flow, Kestra lost its database: everything goes again.
    if (
      kestra.applied === applied &&
      isRecent &&
      (await this.client.HasFlow(SYSTEM_NAMESPACE, cleanup.id))
    ) {
      // The same flows, but a pipeline may have a new name or a new error.
      await this.state.SaveFlows(this.KeepRefused(states, current), current);
      return {};
    }
    const problems = await this.client.Validate(flows);
    const valid = flows.filter((flow, index) => {
      const problem = problems[index];
      if (!problem) return true;
      const state = states.find(({ _id }) => _id === FlowStateId(flow.id));
      Object.assign(state, {
        status: "error",
        message: `Kestra refused it: ${problem.slice(0, 900)}`,
      });
      return false;
    });
    // Not at the top: it needs what Mzinga sets up when it starts.
    const { UsesAdministrationCollection } =
      await import("../collections/Pipelines");
    // Before their first run can exist.
    await this.state.MarkAdminOnly(
      pipelines.filter(UsesAdministrationCollection).map(({ id }) => id),
      current,
    );
    await this.client.Apply(FLOW_NAMESPACE, valid);
    await this.client.Apply(SYSTEM_NAMESPACE, system);
    await this.state.SaveFlows(states, current);
    MZingaLogger.Instance?.info(
      `[PIPELINES] Kestra has ${valid.length} flow(s); ${states.filter((s) => s.status === "error").length} pipeline(s) with an error`,
    );
    return { applied, appliedAt: this.now() };
  }

  /** What Kestra refused stays refused while the flows are the same. */
  private KeepRefused(
    states: FlowState[],
    current: Map<string, any>,
  ): FlowState[] {
    return states.map((state) => {
      const old: FlowState | undefined = current.get(state._id);
      return state.status !== "error" &&
        old?.status === "error" &&
        old.message?.startsWith("Kestra refused it")
        ? { ...state, status: old.status, message: old.message }
        : state;
    });
  }

  private async Load<T>(slug: string): Promise<T[]> {
    const { docs } = await this.payload.find({
      collection: slug as any,
      depth: 0,
      limit: 0,
      pagination: false,
      sort: "createdAt",
      overrideAccess: true,
    });
    return docs as unknown as T[];
  }

  /** Once per problem, not every 30 seconds. */
  private Report(message: string): void {
    if (message && message !== this.failure) {
      MZingaLogger.Instance?.warn(`[PIPELINES] ${message}`);
    } else if (!message && this.failure) {
      MZingaLogger.Instance?.info("[PIPELINES] Kestra is in sync again");
    }
    this.failure = message;
  }

  /** Without change streams, the interval finds the changes. */
  private Watch(): void {
    for (const slug of [PIPELINES_SLUG, PIPELINE_CREDENTIALS_SLUG]) {
      try {
        const stream = (this.payload.db as any).collections?.[slug]?.watch?.(
          [],
          {},
        );
        if (!stream) continue;
        stream.on("change", () => this.Wake());
        stream.on("error", (error: Error) => {
          MZingaLogger.Instance?.debug(
            `[PIPELINES] No change stream, checking every ${INTERVAL_MS / 1000} s: ${error?.message}`,
          );
          stream.close().catch(() => undefined);
        });
        this.streams.push(stream);
      } catch (error) {
        MZingaLogger.Instance?.debug(
          `[PIPELINES] No change stream, checking every ${INTERVAL_MS / 1000} s: ${messageOf(error)}`,
        );
      }
    }
  }
}
