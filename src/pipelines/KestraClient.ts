import { EVENT_INPUT, EVENT_LABEL, FLOW_NAMESPACE } from "./FlowGenerator";
import type { Flow } from "./FlowGenerator";

const API = "/api/v1/main";
const TIMEOUT_MS = 20_000;
const START_TIMEOUT_MS = 10_000;
const MAX_ERROR_LENGTH = 500;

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
      text = await response.text();
    } catch (error) {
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
}
