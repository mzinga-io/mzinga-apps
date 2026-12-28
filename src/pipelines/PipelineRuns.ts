import type { KestraLog, KestraRun } from "./KestraClient";

/**
 * How Mzinga shows the runs of a pipeline: in the words of the pipeline, not
 * of the flow in Kestra, where one step is several tasks. Also used in the
 * admin UI: types only, no Node imports.
 */
export const RUN_STATES = {
  waiting: ["CREATED", "QUEUED"],
  running: [
    "SUBMITTED",
    "RUNNING",
    "RESTARTED",
    "RETRYING",
    "RETRIED",
    "PAUSED",
    "BREAKPOINT",
    "KILLING",
  ],
  succeeded: ["SUCCESS", "SKIPPED"],
  warning: ["WARNING"],
  failed: ["FAILED"],
  stopped: ["KILLED", "CANCELLED"],
} as const;
export type RunState = keyof typeof RUN_STATES;

export type StepState = RunState | "skipped" | "notReached";
export type StartedBy = "event" | "schedule" | "message" | "hand" | "repeat";

export type RunSummary = {
  id: string;
  state: RunState;
  startedBy: StartedBy;
  startedAt: string | null;
  endedAt: string | null;
  durationMs: number | null;
};
export type RunMessage = {
  level: "error" | "warning" | "info";
  message: string;
  at: string | null;
  /** When it came more than once; `at` is the first time. */
  times?: number;
};
export type RunStep = {
  /** `step1`, `publish1`: to ask for its result. */
  key: string;
  name: string;
  kind: "step" | "target";
  state: StepState;
  durationMs: number | null;
  hasResult: boolean;
  messages: RunMessage[];
};
export type RunDetail = RunSummary & {
  /** The condition of the trigger wasn't met: nothing was done. */
  conditionNotMet: boolean;
  /** Names are those of the pipeline now, which has changed since. */
  pipelineChanged: boolean;
  steps: RunStep[];
  /** About the run as a whole. */
  messages: RunMessage[];
};

const MAX_MESSAGES = 100;
const MAX_MESSAGE_LENGTH = 2000;

export const IsOver = (state: RunState): boolean =>
  !["waiting", "running"].includes(state);

export const RunStateOf = (kestra: string): RunState =>
  (Object.keys(RUN_STATES) as RunState[]).find((state) =>
    (RUN_STATES[state] as readonly string[]).includes(kestra),
  ) || "running";

const label = (run: KestraRun, key: string) =>
  run.labels?.find((l) => l.key === key)?.value;

export const EventLabelOf = (run: KestraRun): string | undefined =>
  label(run, "event");

const startedBy = (run: KestraRun): StartedBy => {
  if (label(run, "system.replay") === "true") return "repeat";
  if (EventLabelOf(run)) return "event";
  if (run.trigger?.id === "schedule") return "schedule";
  return run.trigger?.id ? "message" : "hand";
};

const time = (value?: string): number | null => {
  const at = value ? Date.parse(value) : NaN;
  return Number.isNaN(at) ? null : at;
};

const between = (
  states: { startDate?: string; endDate?: string }[],
): number | null => {
  const starts = states.map((s) => time(s.startDate));
  const ends = states.map((s) => time(s.endDate));
  return !states.length || starts.includes(null) || ends.includes(null)
    ? null
    : Math.max(0, Math.max(...ends) - Math.min(...starts));
};

export const SummaryOf = (run: KestraRun): RunSummary => {
  const state = RunStateOf(run.state.current);
  return {
    id: run.id,
    state,
    startedBy: startedBy(run),
    startedAt: run.state.startDate ?? null,
    endedAt: (IsOver(state) && run.state.endDate) || null,
    durationMs: IsOver(state) ? between([run.state]) : null,
  };
};

const LEVELS: Record<string, RunMessage["level"]> = {
  ERROR: "error",
  WARN: "warning",
  INFO: "info",
};
/** Kestra's general line before the one that says what is wrong. */
const GENERAL = "Failed to evaluate expression";
const FAILED_ITEM = /^Loop iteration (\d+) ended in FAILED\b/;

/** Without the general line, when another one of the same task says more. */
export const WithoutGeneral = (logs: KestraLog[]): KestraLog[] =>
  logs.filter(
    (log) =>
      log.message?.trim() !== GENERAL ||
      !logs.some(
        (other) =>
          other.taskId === log.taskId &&
          other.level === "ERROR" &&
          other.message?.trim() !== GENERAL,
      ),
  );

const messagesOf = (logs: KestraLog[]): RunMessage[] =>
  WithoutGeneral(logs)
    .filter((log) => LEVELS[log.level] && log.message?.trim())
    .map((log) => {
      const text = log.message.trim();
      const item = FAILED_ITEM.exec(text);
      return {
        level: LEVELS[log.level],
        message: item
          ? `Item ${Number(item[1]) + 1} failed.`
          : text.slice(0, MAX_MESSAGE_LENGTH),
        at: log.timestamp ?? null,
      };
    })
    // Each repeated attempt says the same.
    .reduce<RunMessage[]>((list, message) => {
      const same = list.find(
        (m) => m.level === message.level && m.message === message.message,
      );
      if (same) {
        same.times = (same.times || 1) + 1;
      } else {
        list.push(message);
      }
      return list;
    }, [])
    .slice(0, MAX_MESSAGES);

type Named = { name?: string; blockType?: string; collectionSlug?: string };

const TASK = /^((?:step|publish)\d+)(?:_|$)/;

const stateOfStep = (
  key: string,
  tasks: KestraRun["taskRunList"],
  run: RunState,
): StepState => {
  if (!tasks.length) {
    return IsOver(run) ? "notReached" : "waiting";
  }
  const states = tasks.map((task) => RunStateOf(task.state.current));
  for (const state of ["failed", "stopped", "warning"] as const) {
    if (states.includes(state)) return state;
  }
  if (states.some((state) => !IsOver(state))) {
    return "running";
  }
  if (
    tasks.some(
      (task) =>
        task.taskId === `${key}_when` && task.state.current === "SKIPPED",
    )
  ) {
    return "skipped";
  }
  // Kestra lets a call that is under way end, then stops before the rest.
  return run === "stopped" &&
    key.startsWith("step") &&
    !tasks.some((task) => task.taskId === key)
    ? "stopped"
    : "succeeded";
};

/**
 * `items`: messages of failed items, which are runs of their own in Kestra.
 * `pipelineChanged`: Kestra has a newer version of the flow than this run.
 */
export const DetailOf = (
  run: KestraRun,
  pipeline: { steps?: Named[]; publications?: Named[] },
  logs: KestraLog[],
  items: KestraLog[],
  pipelineChanged: boolean,
): RunDetail => {
  const summary = SummaryOf(run);
  const tasks = run.taskRunList || [];
  const keyOf = (taskId?: string) => TASK.exec(taskId || "")?.[1];
  const names = new Map<string, string>();
  (pipeline.steps || []).forEach((step, index) =>
    names.set(`step${index + 1}`, step.name || `Step ${index + 1}`),
  );
  (pipeline.publications || []).forEach((target, index) =>
    names.set(
      `publish${index + 1}`,
      target.name || target.collectionSlug || `Target ${index + 1}`,
    ),
  );
  // What ran then and isn't in the pipeline any more.
  for (const { taskId } of tasks) {
    const key = keyOf(taskId);
    if (key && !names.has(key)) {
      names.set(
        key,
        `${key.startsWith("step") ? "Step" : "Target"} ${key.replace(/\D/g, "")}`,
      );
    }
  }
  const conditionNotMet = tasks.some(
    ({ taskId, state }) => taskId === "stop" && state.current === "SUCCESS",
  );
  return {
    ...summary,
    conditionNotMet,
    pipelineChanged,
    steps: conditionNotMet
      ? []
      : Array.from(names, ([key, name]) => {
          const own = tasks.filter(({ taskId }) => keyOf(taskId) === key);
          return {
            key,
            name,
            kind: key.startsWith("step") ? "step" : "target",
            state: stateOfStep(key, own, summary.state),
            durationMs: between(own.map((task) => task.state)),
            hasResult:
              key.startsWith("step") &&
              own.some(
                ({ taskId, state }) =>
                  taskId === key && state.current === "SUCCESS",
              ),
            messages: messagesOf([
              // The messages of the items say more than "it failed".
              ...logs.filter(
                ({ taskId, message }) =>
                  keyOf(taskId) === key &&
                  !(items.length && FAILED_ITEM.test(message?.trim())),
              ),
              ...items.filter(({ taskId }) => keyOf(taskId) === key),
            ]),
          } as RunStep;
        }),
    messages: messagesOf(logs.filter(({ taskId }) => !keyOf(taskId))),
  };
};
