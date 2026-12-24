import { EVENT_LABEL, FLOW_NAMESPACE } from "../FlowGenerator";

/**
 * What the backoffice passes on to Kestra: everything that isn't listed is
 * refused. Each request is about one pipeline, so that it can be checked
 * against the rights of the user (Kestra has only one user, Mzinga).
 */
export type Verdict =
  | { kind: "deny" }
  /** The same for everybody: settings of the pages, descriptions of task types. */
  | { kind: "open" }
  /** Asks about all pipelines: answered with an empty list, so the page shows no error. */
  | { kind: "empty" }
  | { kind: "pipeline"; id: string; action?: string }
  | { kind: "execution"; id: string; action?: string };

const DENY: Verdict = { kind: "deny" };
const EMPTY: Verdict = { kind: "empty" };
const NS = FLOW_NAMESPACE.replace(/\./g, "\\.");
const ID = "([A-Za-z0-9]{1,64})";
const API = "/api/v1/main";

const OPEN = [
  /^\/api\/v1\/(configs(\/login)?|basicAuthValidationErrors)$/,
  /^\/api\/v1\/plugins(\/[\w.$-]+){0,4}$/,
  /^\/api\/v1\/pebble\/(filters|functions)$/,
];

const PIPELINE = [
  new RegExp(
    `^${API}/flows/${NS}/${ID}(/(dependencies|graph|revisions|tasks/[\\w-]+))?$`,
  ),
  new RegExp(`^${API}/triggers/${NS}/${ID}$`),
  new RegExp(`^${API}/concurrency-limit/${NS}/${ID}$`),
  new RegExp(`^${API}/executions/flows/${NS}/${ID}$`),
  new RegExp(
    `^${API}/executions/namespaces/${NS}/flows/${ID}/average-duration$`,
  ),
  new RegExp(
    `^${API}/metrics/(?:names|tasks|aggregates)/${NS}/${ID}(/[\\w.-]+){0,2}$`,
  ),
];

const EXECUTION = [
  new RegExp(
    `^${API}/executions/${ID}(/(flow|follow|follow-dependencies|graph|file|file/metas|file/preview))?$`,
  ),
  new RegExp(`^${API}/logs/${ID}(/(download|follow))?$`),
  new RegExp(`^${API}/outputs/executions/${ID}$`),
  new RegExp(`^${API}/outputs/tasks/${ID}(/[A-Za-z0-9]+)?$`),
  new RegExp(`^${API}/metrics/${ID}$`),
];

/** Lists: allowed only when they ask for one pipeline. */
const SEARCHES = [
  `${API}/executions/search`,
  `${API}/logs/search`,
  `${API}/triggers/search`,
];
const FLOW_FILTER = /^filters\[flowId\]\[(EQUALS|IN)\]$/;

const RUN = new RegExp(`^${API}/executions/${NS}/${ID}(/validate)?$`);
// Not eval: it shows the value of any expression, secrets included.
const ACTIONS = new RegExp(
  `^${API}/executions/${ID}/actions/(replay|replay-with-inputs|restart|kill)$`,
);

/** What Kestra reads in the same way as Mzinga; its values are never expressions. */
const PLAIN_LABEL = /^([\w.-]{1,100}):([^{},\p{Cc}]{0,200})$/u;

/**
 * "Prefill" copies the labels of an earlier run. With the label of an event,
 * the targets would take the new run for a repeated one and write nothing.
 */
export const WithoutEventLabel = (query: URLSearchParams): URLSearchParams =>
  new URLSearchParams(
    Array.from(query.entries()).filter(([name, value]) => {
      if (!/^\s*labels/i.test(name)) {
        return true;
      }
      const label = PLAIN_LABEL.exec(value);
      return label && label[1].toLowerCase() !== EVENT_LABEL;
    }),
  );

/** Files of the run itself; Kestra would also open some others. */
const isOwnFile = (run: string, query: URLSearchParams): boolean => {
  const paths = query.getAll("path");
  return (
    paths.length === 1 &&
    paths[0].startsWith("kestra:///") &&
    paths[0].includes(`/executions/${run}/`) &&
    !/\.\.|[%\\]/.test(paths[0])
  );
};

export const SplitAddress = (address: string) => {
  const at = address.indexOf("?");
  return {
    path: at < 0 ? address : address.slice(0, at),
    query: new URLSearchParams(at < 0 ? "" : address.slice(at + 1)),
  };
};

export const JoinAddress = (path: string, query: URLSearchParams): string => {
  const text = query.toString();
  return text ? `${path}?${text}` : path;
};

/** `path` as received, without the query and without Mzinga's prefix. */
export const JudgeKestraRequest = (
  method: string,
  path: string,
  query: URLSearchParams,
): Verdict => {
  // No list matches an encoded or relative path.
  if (path.length > 500) {
    return DENY;
  }
  if (method === "GET" || method === "HEAD") {
    if (OPEN.some((pattern) => pattern.test(path))) {
      return { kind: "open" };
    }
    if (SEARCHES.includes(path)) {
      const flows = Array.from(query.entries()).filter(([key]) =>
        /flowId/i.test(key),
      );
      return flows.length === 1 &&
        FLOW_FILTER.test(flows[0][0]) &&
        new RegExp(`^${ID}$`).test(flows[0][1])
        ? { kind: "pipeline", id: flows[0][1] }
        : EMPTY;
    }
    if (path === `${API}/flows/search`) {
      return EMPTY;
    }
    // Before the executions: `search` and `flows` look like an ID.
    for (const pattern of PIPELINE) {
      const match = pattern.exec(path);
      if (match) {
        return { kind: "pipeline", id: match[1] };
      }
    }
    for (const pattern of EXECUTION) {
      const match = pattern.exec(path);
      if (match) {
        return match[2]?.startsWith("/file") && !isOwnFile(match[1], query)
          ? DENY
          : { kind: "execution", id: match[1] };
      }
    }
    return DENY;
  }
  if (method === "POST" && path === `${API}/dashboards/charts/preview`) {
    return EMPTY;
  }
  // Checks the text the page shows and lists the parts of task types. Runs nothing.
  if (
    method === "POST" &&
    [`${API}/flows/validate`, "/api/v1/plugins/pluginUiManifest"].includes(path)
  ) {
    return { kind: "open" };
  }
  const run = method === "POST" && RUN.exec(path);
  if (run) {
    return {
      kind: "pipeline",
      id: run[1],
      ...(run[2] ? {} : { action: "run" }),
    };
  }
  const action = ACTIONS.exec(path);
  if (action && method === (action[2] === "kill" ? "DELETE" : "POST")) {
    return {
      kind: "execution",
      id: action[1],
      action: action[2] === "replay-with-inputs" ? "replay" : action[2],
    };
  }
  return DENY;
};
