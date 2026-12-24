import type { Payload } from "mzinga";

/**
 * What the sync with Kestra knows, in a plain MongoDB collection: writes here
 * make no version, event or audit entry of the pipeline.
 */
export const PIPELINE_STATE_COLLECTION = "mzinga_pipeline_state";

/** The sync checks every 30 seconds; without a check for this long it isn't running. */
const STALE_MS = 3 * 60_000;
/** Lists read the state once, not once per pipeline. */
const CACHE_MS = 1_000;

export type ActivationStatus = "active" | "disabled" | "pending" | "error";

/** Shown with each pipeline: whether Kestra has it as it is defined now. */
export type Activation = {
  status: ActivationStatus;
  message?: string;
  checkedAt?: string;
};

export type FlowState = {
  _id: string;
  kind: "flow";
  status: "active" | "disabled" | "error";
  message?: string;
  /** `updatedAt` of the pipeline that this is about. */
  version: string;
};

export type KestraState = {
  _id: "kestra";
  kind: "kestra";
  ok: boolean;
  message?: string;
  checkedAt: Date;
  /** Hash of the flows Kestra has, and when they were last sent. */
  applied?: string;
  appliedAt?: Date;
  /** The API client Kestra uses, and the key it was last given. */
  clientId?: string;
  clientKeyIndex?: string;
};

type StateCollection = {
  find(filter: object): { toArray(): Promise<any[]> };
  updateOne(
    filter: object,
    update: object,
    options?: object,
  ): Promise<{ matchedCount: number; upsertedCount?: number }>;
  deleteMany(filter: object): Promise<unknown>;
  deleteOne(filter: object): Promise<unknown>;
};

const ADMIN_ONLY = "adminOnly:";
const DUPLICATE_KEY = 11000;

export const FlowStateId = (pipelineId: string): string => `flow:${pipelineId}`;

const iso = (value: unknown): string =>
  value ? new Date(value as string).toISOString() : "";

export class PipelineState {
  private static caches = new WeakMap<
    object,
    { at: number; states: Promise<Map<string, any>> }
  >();

  constructor(private readonly collection: () => StateCollection) {}

  static Of(payload: Payload): PipelineState {
    return new PipelineState(() =>
      (payload.db as any).connection.db.collection(PIPELINE_STATE_COLLECTION),
    );
  }

  /** Every state by ID, at most a second old. */
  static Cached(payload: Payload, now = Date.now()): Promise<Map<string, any>> {
    const cached = PipelineState.caches.get(payload);
    if (cached && now - cached.at < CACHE_MS) {
      return cached.states;
    }
    const states = PipelineState.Of(payload).All();
    PipelineState.caches.set(payload, { at: now, states });
    states.catch(() => PipelineState.caches.delete(payload));
    return states;
  }

  async All(): Promise<Map<string, any>> {
    const docs = await this.collection().find({}).toArray();
    return new Map(docs.map((doc) => [doc._id, doc]));
  }

  /**
   * One process at a time talks to Kestra. A stopped one releases the lease; a
   * crashed one loses it after `leaseMs`.
   */
  async TakeLease(owner: string, leaseMs: number, now: Date): Promise<boolean> {
    try {
      const { matchedCount, upsertedCount } = await this.collection().updateOne(
        { _id: "lease", $or: [{ owner }, { until: { $lte: now } }] },
        { $set: { owner, until: new Date(now.getTime() + leaseMs) } },
        { upsert: true },
      );
      return Boolean(matchedCount || upsertedCount);
    } catch (error) {
      // Someone else holds it: the insert finds the same ID.
      if ((error as { code?: number }).code === DUPLICATE_KEY) {
        return false;
      }
      throw error;
    }
  }

  async ReleaseLease(owner: string): Promise<void> {
    await this.collection().deleteOne({ _id: "lease", owner });
  }

  async SaveKestra(state: Partial<KestraState>): Promise<void> {
    const unset = Object.entries(state)
      .filter(([, value]) => value === undefined)
      .map(([key]) => [key, ""]);
    await this.collection().updateOne(
      { _id: "kestra" },
      {
        $set: Object.fromEntries(
          Object.entries({ kind: "kestra", ...state }).filter(
            ([, value]) => value !== undefined,
          ),
        ),
        ...(unset.length ? { $unset: Object.fromEntries(unset) } : {}),
      },
      { upsert: true },
    );
  }

  /**
   * Remembers which pipelines use an administration collection, for good: only
   * admins may see their runs, also the old ones after the pipeline changed.
   */
  async MarkAdminOnly(ids: string[], current: Map<string, any>): Promise<void> {
    for (const id of ids) {
      const _id = `${ADMIN_ONLY}${id}`;
      if (!current.has(_id)) {
        await this.collection().updateOne(
          { _id },
          { $set: { kind: "adminOnly" } },
          { upsert: true },
        );
      }
    }
  }

  async AdminOnly(): Promise<Set<string>> {
    const docs = await this.collection().find({ kind: "adminOnly" }).toArray();
    return new Set(docs.map(({ _id }) => _id.slice(ADMIN_ONLY.length)));
  }

  /** Writes only what changed, and forgets deleted pipelines. */
  async SaveFlows(
    states: FlowState[],
    current: Map<string, any>,
  ): Promise<void> {
    for (const { _id, ...state } of states) {
      const old = current.get(_id);
      if (
        old?.status !== state.status ||
        old?.version !== state.version ||
        (old?.message ?? "") !== (state.message ?? "")
      ) {
        await this.collection().updateOne(
          { _id },
          { $set: { ...state, message: state.message ?? null } },
          { upsert: true },
        );
      }
    }
    await this.collection().deleteMany({
      kind: "flow",
      _id: { $nin: states.map(({ _id }) => _id) },
    });
  }
}

/** Never "active" on old information: the definition or Kestra may have changed. */
export const ActivationOf = (
  pipeline: { id: string; updatedAt?: string },
  states: Map<string, any>,
  now: Date = new Date(),
): Activation => {
  const kestra: KestraState | undefined = states.get("kestra");
  const flow: FlowState | undefined = states.get(FlowStateId(pipeline.id));
  const checkedAt = kestra?.checkedAt && iso(kestra.checkedAt);
  const answer = (status: ActivationStatus, message?: string): Activation => ({
    status,
    ...(message ? { message } : {}),
    ...(checkedAt ? { checkedAt } : {}),
  });
  if (!kestra) {
    return answer("pending", "Not sent to Kestra yet.");
  }
  if (now.getTime() - new Date(kestra.checkedAt).getTime() > STALE_MS) {
    return answer(
      "pending",
      "Mzinga hasn't checked Kestra for some minutes, so this may have changed.",
    );
  }
  // An error in the definition stays true while Kestra is away.
  const isCurrent = flow?.version === iso(pipeline.updatedAt);
  if (isCurrent && flow.status === "error") {
    return answer("error", flow.message);
  }
  if (!kestra.ok) {
    return answer("pending", kestra.message);
  }
  return isCurrent
    ? answer(flow.status, flow.message)
    : answer("pending", "Being sent to Kestra.");
};
