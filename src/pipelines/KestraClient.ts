import {
  EVENT_INPUT,
  EVENT_LABEL,
  FLOW_NAMESPACE,
  PREVIEW_FLOW,
  SYSTEM_NAMESPACE,
} from "./FlowGenerator";
import type { Flow } from "./FlowGenerator";

const API = "/api/v1/main";
const TIMEOUT_MS = 20_000;
const START_TIMEOUT_MS = 10_000;
const MAX_ERROR_LENGTH = 500;
const MAX_ANSWER_BYTES = 50_000_000;
export const TOO_LARGE = 413;

/** `status` is undefined when Kestra didn't answer. */
export class KestraError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
  }
}

type Env = Record<string, unknown>;

type KestraStateOf = {
  current: string;
  startDate?: string;
  endDate?: string;
};

/** A run, as far as Mzinga reads it. */
export type KestraRun = {
  id: string;
  namespace: string;
  flowId: string;
  flowRevision?: number;
  parentId?: string;
  /** Of an item of a "for each" step; from 0. */
  loopRun?: { index?: number };
  state: KestraStateOf;
  labels?: { key: string; value: string }[];
  trigger?: { id?: string; variables?: Record<string, unknown> };
  inputs?: Record<string, unknown>;
  taskRunList?: { id: string; taskId: string; state: KestraStateOf }[];
};

export type KestraLog = {
  taskId?: string;
  timestamp?: string;
  level: string;
  message?: string;
};

/** Kestra's own explanation, or the start of the answer. */
const reason = (text: string): string => {
  try {
    const { detail, message, title } = JSON.parse(text);
    return String(detail || message || title || text).slice(
      0,
      MAX_ERROR_LENGTH,
    );
  } catch {
    return text.slice(0, MAX_ERROR_LENGTH);
  }
};

// JSON is YAML, and has no surprises with types or quotes.
const documents = (flows: Flow[]): string =>
  flows.map((flow) => JSON.stringify(flow)).join("\n---\n");

const readText = async (
  response: Response,
  maxBytes: number,
): Promise<string> => {
  if (!response.body) {
    return response.text();
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = response.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      return Buffer.concat(chunks).toString("utf8");
    }
    size += value.length;
    if (size > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new KestraError("The answer of Kestra is too large.", TOO_LARGE);
    }
    chunks.push(value);
  }
};

/** The Kestra that the chart installs next to Mzinga (K9). */
export class KestraClient {
  constructor(
    private readonly url: string,
    private readonly username: string,
    private readonly password: string,
    private readonly fetchFn: typeof fetch = fetch,
  ) {}

  /** Null without the chart's settings. */
  static FromEnv(env: Env, fetchFn: typeof fetch = fetch): KestraClient | null {
    const text = (name: string) => String(env[name] ?? "").trim();
    const url = text("MZINGA_KESTRA_URL").replace(/\/+$/, "");
    const username = text("MZINGA_KESTRA_USERNAME");
    const password = text("MZINGA_KESTRA_PASSWORD");
    return url && username && password
      ? new KestraClient(url, username, password, fetchFn)
      : null;
  }

  private async Request(
    path: string,
    init: RequestInit = {},
    timeoutMs = TIMEOUT_MS,
    maxBytes = MAX_ANSWER_BYTES,
  ): Promise<{ status: number; text: string }> {
    let response: Response;
    let text: string;
    try {
      response = await this.fetchFn(`${this.url}${API}${path}`, {
        ...init,
        headers: {
          ...(init.headers as Record<string, string>),
          Authorization: `Basic ${Buffer.from(`${this.username}:${this.password}`).toString("base64")}`,
        },
        redirect: "error",
        signal: AbortSignal.timeout(timeoutMs),
      });
      text = await readText(response, maxBytes);
    } catch (error) {
      if (error instanceof KestraError) {
        throw error;
      }
      const { message, cause } = error as Error & { cause?: Error };
      throw new KestraError(
        `Kestra doesn't answer: ${cause?.message || message}`,
      );
    }
    if (!response.ok) {
      throw new KestraError(
        response.status === 401
          ? "Kestra refused Mzinga's user name or password."
          : `Kestra answered ${response.status}: ${reason(text)}`,
        response.status,
      );
    }
    return { status: response.status, text };
  }

  async HasFlow(namespace: string, id: string): Promise<boolean> {
    try {
      await this.Request(`/flows/${namespace}/${id}`);
      return true;
    } catch (error) {
      if ((error as KestraError).status === 404) {
        return false;
      }
      throw error;
    }
  }

  /** What is wrong with each flow, in the same order; undefined when it is valid. */
  async Validate(flows: Flow[]): Promise<(string | undefined)[]> {
    if (!flows.length) {
      return [];
    }
    const { text } = await this.Request("/flows/validate", {
      method: "POST",
      headers: { "Content-Type": "application/x-yaml" },
      body: documents(flows),
    });
    const results: { index: number; constraints?: string }[] = JSON.parse(text);
    return flows.map(
      (_, index) =>
        results.find((r) => r.index === index)?.constraints || undefined,
    );
  }

  /**
   * Makes the namespace hold exactly these flows. Kestra makes no new revision
   * of the ones that didn't change, and applies nothing if one is invalid.
   */
  async Apply(namespace: string, flows: Flow[]): Promise<void> {
    await this.Request(`/flows/${namespace}?delete=true`, {
      method: "POST",
      headers: { "Content-Type": "application/x-yaml" },
      body: documents(flows),
    });
  }

  /**
   * Starts a run with the exact JSON of the event. The label makes the targets
   * take it once, also when it is sent again; runs by hand don't have it.
   */
  async Start(flowId: string, event: string, eventId: string): Promise<void> {
    const label = encodeURIComponent(
      `${EVENT_LABEL}:${eventId.replace(/[^A-Za-z0-9._-]/g, "").slice(0, 64)}`,
    );
    const body = new FormData();
    body.append(EVENT_INPUT, event);
    await this.Request(
      `/executions/${FLOW_NAMESPACE}/${encodeURIComponent(flowId)}?labels=${label}`,
      { method: "POST", body },
      START_TIMEOUT_MS,
    );
  }

  private async Json<T>(path: string, maxBytes?: number): Promise<T> {
    const { text } = await this.Request(path, {}, TIMEOUT_MS, maxBytes);
    return JSON.parse(text) as T;
  }

  /** Newest first. The items of a "for each" step are runs of their own: not here. */
  async Runs(
    flowId: string,
    { page = 1, size = 20, states = [] as string[] } = {},
  ): Promise<{ results: KestraRun[]; total: number }> {
    const query = new URLSearchParams({
      page: String(page),
      size: String(size),
      sort: "state.startDate:desc",
      "filters[namespace][EQUALS]": FLOW_NAMESPACE,
      "filters[flowId][EQUALS]": flowId,
      ...(states.length ? { "filters[state][IN]": states.join(",") } : {}),
    });
    return this.Json(`/executions/search?${query}`);
  }

  /** The items of "for each" steps that failed, newest first. */
  async FailedItems(flowId: string, size: number): Promise<KestraRun[]> {
    const query = new URLSearchParams({
      size: String(size),
      sort: "state.startDate:desc",
      "filters[namespace][EQUALS]": FLOW_NAMESPACE,
      "filters[flowId][EQUALS]": flowId,
      "filters[kind][IN]": "LOOP",
      "filters[state][IN]": "FAILED",
    });
    return (
      await this.Json<{ results: KestraRun[] }>(`/executions/search?${query}`)
    ).results;
  }

  /** Null when there is none, or when it isn't of this pipeline. */
  async Run(flowId: string, runId: string): Promise<KestraRun | null> {
    try {
      const run = await this.Json<KestraRun>(
        `/executions/${encodeURIComponent(runId)}`,
      );
      return run.namespace === FLOW_NAMESPACE && run.flowId === flowId
        ? run
        : null;
    } catch (error) {
      if ((error as KestraError).status === 404) {
        return null;
      }
      throw error;
    }
  }

  async Logs(runId: string): Promise<KestraLog[]> {
    return this.Json(`/logs/${encodeURIComponent(runId)}`);
  }

  /** What a task gave, by its ID in the run. */
  async Outputs(
    runId: string,
    taskRunId: string,
    maxBytes: number,
  ): Promise<Record<string, unknown>> {
    return this.Json(
      `/outputs/tasks/${encodeURIComponent(runId)}/${encodeURIComponent(taskRunId)}`,
      maxBytes,
    );
  }

  /** Of the flow as it is now. */
  async Revision(flowId: string): Promise<number> {
    return (
      await this.Json<{ revision: number }>(
        `/flows/${FLOW_NAMESPACE}/${encodeURIComponent(flowId)}`,
      )
    ).revision;
  }

  /** A new run by hand: without the label of an event, it always writes. */
  async StartByHand(
    flowId: string,
    inputs: Record<string, string> = {},
  ): Promise<string> {
    const body = new FormData();
    Object.entries(inputs).forEach(([name, value]) => body.append(name, value));
    const { text } = await this.Request(
      `/executions/${FLOW_NAMESPACE}/${encodeURIComponent(flowId)}`,
      { method: "POST", body },
    );
    return JSON.parse(text).id;
  }

  /** A new run with the data, trigger and labels of an earlier one. */
  async Replay(runId: string, revision: number): Promise<string> {
    const { text } = await this.Request(
      `/executions/${encodeURIComponent(runId)}/actions/replay?revision=${revision}`,
      { method: "POST" },
    );
    return JSON.parse(text).id;
  }

  /** Waits for the end. The result is `{ v }` as text. */
  async Preview(expression: string, data: string): Promise<KestraRun> {
    const body = new FormData();
    body.append("expression", `$string({"v": (${expression}\n)})`);
    body.append("data", data);
    const { text } = await this.Request(
      `/executions/${SYSTEM_NAMESPACE}/${PREVIEW_FLOW}?wait=true`,
      { method: "POST", body },
    );
    return JSON.parse(text);
  }

  async DeleteRun(runId: string): Promise<void> {
    await this.Request(
      `/executions/${encodeURIComponent(runId)}?deleteLogs=true&deleteMetrics=true&deleteStorage=true`,
      { method: "DELETE" },
    );
  }

  async Kill(runId: string): Promise<void> {
    await this.Request(
      `/executions/${encodeURIComponent(runId)}/actions/kill`,
      {
        method: "DELETE",
      },
    );
  }
}
