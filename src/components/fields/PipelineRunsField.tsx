import { Button } from "mzinga/components/elements";
import { useConfig, useDocumentInfo } from "mzinga/components/utilities";
import React, { useCallback, useEffect, useState } from "react";
import { PIPELINES_SLUG } from "../../pipelines/PipelineModel";
import { IsOver, RUN_STATES } from "../../pipelines/PipelineRuns";
import type {
  RunDetail,
  RunMessage,
  RunState,
  RunSummary,
  StartedBy,
  StepState,
} from "../../pipelines/PipelineRuns";

const REFRESH_MS = 3_000;
const PAGE_SIZE = 10;

const LOOK: Record<StepState, { label: string; color: string }> = {
  waiting: { label: "Waiting", color: "var(--theme-elevation-500)" },
  running: { label: "Running", color: "var(--theme-warning-600)" },
  succeeded: { label: "Succeeded", color: "var(--theme-success-600)" },
  warning: { label: "Some items failed", color: "var(--theme-warning-600)" },
  failed: { label: "Failed", color: "var(--theme-error-500)" },
  stopped: { label: "Stopped", color: "var(--theme-elevation-500)" },
  skipped: { label: "Skipped", color: "var(--theme-elevation-500)" },
  notReached: { label: "Not reached", color: "var(--theme-elevation-500)" },
};
const STARTED_BY: Record<StartedBy, string> = {
  event: "Event",
  schedule: "Schedule",
  message: "Message",
  hand: "By hand",
  repeat: "Repeated",
};

const cell: React.CSSProperties = {
  padding: "6px 8px",
  borderBottom: "1px solid var(--theme-elevation-100)",
  textAlign: "left",
  verticalAlign: "top",
};
const middle: React.CSSProperties = { ...cell, verticalAlign: "middle" };
const text: React.CSSProperties = {
  whiteSpace: "pre-wrap",
  overflowWrap: "anywhere",
  margin: "4px 0",
};
const row: React.CSSProperties = {
  display: "flex",
  flexWrap: "wrap",
  gap: 8,
  alignItems: "center",
};

const duration = (ms: number | null): string => {
  if (ms === null) return "";
  if (ms < 1000) return `${ms} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`;
  return `${Math.floor(ms / 60_000)} min ${Math.round((ms % 60_000) / 1000)} s`;
};

const State: React.FC<{ state: StepState }> = ({ state }) => (
  <span style={{ whiteSpace: "nowrap" }} data-state={state}>
    <span aria-hidden style={{ color: LOOK[state]?.color }}>
      ●
    </span>{" "}
    {LOOK[state]?.label || state}
  </span>
);

const Small: React.FC<{
  disabled?: boolean;
  onClick: () => void;
  children: React.ReactNode;
}> = ({ disabled, onClick, children }) => (
  <Button
    buttonStyle="secondary"
    size="small"
    disabled={disabled}
    onClick={onClick}
  >
    {children}
  </Button>
);

const Messages: React.FC<{ messages: RunMessage[] }> = ({ messages }) => (
  <>
    {messages.map(({ level, message, at, times }, index) => (
      <p
        key={`${at}-${index}`}
        style={{
          ...text,
          ...(level === "error" ? { color: "var(--theme-error-500)" } : {}),
        }}
      >
        {message}
        {times > 1 && ` (${times} times)`}
      </p>
    ))}
  </>
);

type Ask = (
  path: string,
  init?: RequestInit,
) => Promise<{ json?: any; error?: string }>;

/** What a step got or gave; asked for only when someone wants to see it. */
const Data: React.FC<{ ask: Ask; path: string; label: string }> = ({
  ask,
  path,
  label,
}) => {
  const [shown, setShown] = useState<string | null>(null);
  const toggle = async () => {
    if (shown !== null) {
      setShown(null);
      return;
    }
    const { json, error } = await ask(path);
    setShown(error || JSON.stringify(json?.data ?? null, null, 2));
  };
  return (
    <>
      <button
        type="button"
        aria-expanded={shown !== null}
        onClick={() => void toggle()}
        style={{
          background: "none",
          border: 0,
          padding: 0,
          color: "inherit",
          cursor: "pointer",
          textDecoration: "underline",
        }}
      >
        {shown === null ? `Show ${label}` : `Hide ${label}`}
      </button>
      {shown !== null && (
        <pre style={{ ...text, maxHeight: 320, overflow: "auto" }}>{shown}</pre>
      )}
    </>
  );
};

const Detail: React.FC<{ ask: Ask; run: RunSummary }> = ({ ask, run }) => {
  const [detail, setDetail] = useState<RunDetail | null>(null);
  const [problem, setProblem] = useState("");
  const { id, state } = run;

  useEffect(() => {
    let isCurrent = true;
    const load = async () => {
      const { json, error } = await ask(`/${id}`);
      if (isCurrent) {
        setProblem(error || "");
        if (json) setDetail(json);
      }
    };
    void load();
    if (IsOver(state)) {
      // Kestra writes the last messages a little after the end.
      const again = setTimeout(() => void load(), REFRESH_MS);
      return () => {
        isCurrent = false;
        clearTimeout(again);
      };
    }
    const timer = setInterval(() => void load(), REFRESH_MS);
    return () => {
      isCurrent = false;
      clearInterval(timer);
    };
  }, [ask, id, state]);

  if (problem) return <p role="alert">{problem}</p>;
  if (!detail) return <p>Loading…</p>;
  return (
    <div>
      {detail.pipelineChanged && (
        <p>
          The pipeline has changed since this run. The names are those of
          today&apos;s steps.
        </p>
      )}
      {detail.conditionNotMet && (
        <p>The condition of the trigger wasn&apos;t true: nothing was done.</p>
      )}
      <Messages messages={detail.messages} />
      <Data ask={ask} path={`/${id}/data/start`} label="what started it" />
      {detail.steps.length > 0 && (
        <table style={{ width: "100%", borderCollapse: "collapse" }}>
          <thead>
            <tr>
              <th style={cell}>Step or target</th>
              <th style={cell}>State</th>
              <th style={cell}>Time</th>
            </tr>
          </thead>
          <tbody>
            {detail.steps.map((step) => (
              <tr key={step.key} data-step={step.key}>
                <td style={{ ...cell, width: "65%" }}>
                  {step.name}
                  <Messages messages={step.messages} />
                  {step.hasResult && (
                    <div>
                      <Data
                        ask={ask}
                        path={`/${id}/data/${step.key}`}
                        label="result"
                      />
                    </div>
                  )}
                </td>
                <td style={cell}>
                  <State state={step.state} />
                </td>
                <td style={cell}>{duration(step.durationMs)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <p style={{ marginTop: 8 }}>
        Run <code>{id}</code>
      </p>
    </div>
  );
};

const sampleOf = (trigger: any): string =>
  JSON.stringify(
    trigger?.type === "event"
      ? {
          subject: `${trigger.collectionSlug}/1`,
          data: { operation: trigger.operations?.[0], doc: { id: "1" } },
        }
      : {},
    null,
    2,
  );

/**
 * The runs of a pipeline (KI3), for everyone who may see the pipeline: owners
 * with a custom role can't open Kestra's own pages.
 */
const PipelineRunsField: React.FC = () => {
  const config = useConfig();
  const { id } = useDocumentInfo();
  const base = `${config.serverURL}${config.routes.api}/${PIPELINES_SLUG}/${id}`;
  const [runs, setRuns] = useState<RunSummary[] | null>(null);
  const [pages, setPages] = useState(1);
  const [page, setPage] = useState(1);
  const [state, setState] = useState<RunState | "">("");
  const [open, setOpen] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const [isBusy, setIsBusy] = useState(false);
  const [input, setInput] = useState<string | null>(null);

  const call = useCallback(async (url: string, init: RequestInit = {}) => {
    try {
      const res = await fetch(url, { credentials: "include", ...init });
      const json = await res.json().catch(() => ({}));
      return res.ok
        ? { json }
        : { error: json?.errors?.[0]?.message || "That didn't work." };
    } catch {
      return { error: "Mzinga doesn't answer." };
    }
  }, []);
  const ask: Ask = useCallback(
    (path, init) => call(`${base}/runs${path}`, init),
    [base, call],
  );

  const load = useCallback(async () => {
    const query = new URLSearchParams({
      page: String(page),
      limit: String(PAGE_SIZE),
      ...(state ? { state } : {}),
    });
    const { json, error } = await ask(`?${query}`);
    if (error) {
      setMessage(error);
      setRuns((old) => old || []);
      return;
    }
    setRuns(json.docs);
    setPages(json.totalPages);
  }, [ask, page, state]);

  useEffect(() => {
    if (id) void load();
  }, [id, load]);

  const isActive = (runs || []).some((run) => !IsOver(run.state));
  useEffect(() => {
    if (!isActive) return undefined;
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") void load();
    }, REFRESH_MS);
    return () => clearInterval(timer);
  }, [isActive, load]);

  if (!id) return null;

  const act = async (path: string, body?: object) => {
    setIsBusy(true);
    setMessage("");
    const { json, error } = await ask(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body || {}),
    });
    if (error) {
      setMessage(error);
    } else {
      setInput(null);
      setPage(1);
      setState("");
      setOpen(json.id);
      // Kestra lists a new run a moment later.
      await new Promise((done) => setTimeout(done, 700));
      await load();
    }
    setIsBusy(false);
  };

  const runNow = async () => {
    setMessage("");
    const { json, error } = await call(`${base}?depth=0`);
    if (error) {
      setMessage(error);
    } else if (json.trigger?.type === "schedule") {
      await act("");
    } else {
      setInput(sampleOf(json.trigger));
    }
  };

  const startWithInput = async () => {
    let data: unknown;
    try {
      data = JSON.parse(input);
    } catch {
      setMessage("This isn't valid JSON.");
      return;
    }
    await act("", { data });
  };

  return (
    <div className="field-type" data-field="runs">
      <h3>Runs</h3>
      <p>
        Every run is a real one, also by hand: it uses the saved pipeline and
        writes to its targets.
      </p>
      <div style={row}>
        <Small disabled={isBusy} onClick={() => void runNow()}>
          Run now
        </Small>
        <Small disabled={isBusy} onClick={() => void load()}>
          Refresh
        </Small>
        <label>
          Show{" "}
          <select
            value={state}
            onChange={(e) => {
              setPage(1);
              setState(e.target.value as RunState | "");
            }}
          >
            <option value="">all runs</option>
            {(Object.keys(RUN_STATES) as RunState[]).map((name) => (
              <option key={name} value={name}>
                {LOOK[name].label}
              </option>
            ))}
          </select>
        </label>
      </div>
      {input !== null && (
        <div style={{ margin: "12px 0" }}>
          <label htmlFor="pipeline-run-input">
            What the pipeline gets, as JSON
          </label>
          <textarea
            id="pipeline-run-input"
            rows={8}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            style={{ width: "100%", fontFamily: "monospace" }}
          />
          <div style={row}>
            <Small disabled={isBusy} onClick={() => void startWithInput()}>
              Start
            </Small>
            <Small onClick={() => setInput(null)}>Cancel</Small>
          </div>
        </div>
      )}
      <div aria-live="polite">{message && <p>{message}</p>}</div>
      {runs?.length ? (
        <table style={{ width: "100%", borderCollapse: "collapse" }}>
          <thead>
            <tr>
              <th style={cell}>Started</th>
              <th style={cell}>By</th>
              <th style={cell}>State</th>
              <th style={cell}>Time</th>
              <th style={cell} aria-label="Actions" />
            </tr>
          </thead>
          <tbody>
            {runs.map((run) => (
              <React.Fragment key={run.id}>
                <tr data-run={run.id}>
                  <td style={middle}>
                    {run.startedAt
                      ? new Date(run.startedAt).toLocaleString()
                      : ""}
                  </td>
                  <td style={middle}>{STARTED_BY[run.startedBy]}</td>
                  <td style={middle}>
                    <State state={run.state} />
                  </td>
                  <td style={middle}>{duration(run.durationMs)}</td>
                  <td style={middle}>
                    <div style={row}>
                      <Small
                        onClick={() => setOpen(open === run.id ? null : run.id)}
                      >
                        {open === run.id ? "Hide details" : "Details"}
                      </Small>
                      {IsOver(run.state) ? (
                        <Small
                          disabled={isBusy}
                          onClick={() => void act(`/${run.id}/repeat`)}
                        >
                          Run again
                        </Small>
                      ) : (
                        <Small
                          disabled={isBusy}
                          onClick={() => void act(`/${run.id}/stop`)}
                        >
                          Stop
                        </Small>
                      )}
                    </div>
                  </td>
                </tr>
                {open === run.id && (
                  <tr>
                    <td colSpan={5} style={{ ...cell, paddingLeft: 24 }}>
                      <Detail ask={ask} run={run} />
                    </td>
                  </tr>
                )}
              </React.Fragment>
            ))}
          </tbody>
        </table>
      ) : (
        runs && !message && <p>No runs.</p>
      )}
      {pages > 1 && (
        <div style={{ ...row, marginTop: 8 }}>
          <Small disabled={page <= 1} onClick={() => setPage(page - 1)}>
            Newer
          </Small>
          <span>
            Page {page} of {pages}
          </span>
          <Small disabled={page >= pages} onClick={() => setPage(page + 1)}>
            Older
          </Small>
        </div>
      )}
    </div>
  );
};

export default PipelineRunsField;
