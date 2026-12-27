import { Button } from "mzinga/components/elements";
import { useFormFields } from "mzinga/components/forms";
import { useConfig, useDocumentInfo } from "mzinga/components/utilities";
import React, { useState } from "react";
import { PIPELINES_SLUG } from "../../pipelines/PipelineModel";
import type { RunSummary } from "../../pipelines/PipelineRuns";
import type { PreviewResult } from "../../pipelines/PipelinePreview";
import { SampleEvent, WhereIsSample } from "../../pipelines/PreviewSample";
import { JSONATA_HELP_PATH } from "../../pipelines/ui/KestraUiAccess";

const RUNS_TO_LOOK_AT = 5;

const pre: React.CSSProperties = {
  whiteSpace: "pre-wrap",
  overflowWrap: "anywhere",
  maxHeight: 320,
  overflow: "auto",
  margin: "8px 0",
};
const row: React.CSSProperties = {
  display: "flex",
  flexWrap: "wrap",
  gap: 8,
  alignItems: "center",
};

/**
 * Under each JSONata: the help page, and the result of the expression for
 * sample data (KI6), by hand or from an earlier run. Works before saving.
 */
const JsonataTryIt: React.FC<{ path: string; expression?: string }> = ({
  path,
  expression,
}) => {
  const config = useConfig();
  const { id } = useDocumentInfo();
  const trigger = useFormFields(
    ([fields]) => fields["trigger.type"]?.value as string,
  );
  const collection = useFormFields(
    ([fields]) => fields["trigger.collectionSlug"]?.value as string,
  );
  const steps = useFormFields(([fields]) => Number(fields.steps?.value) || 0);
  const [isOpen, setIsOpen] = useState(false);
  const [data, setData] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const [result, setResult] = useState<PreviewResult | null>(null);
  const [isBusy, setIsBusy] = useState(false);
  const base = `${config.serverURL}${config.routes.api}/${PIPELINES_SLUG}`;
  const sample = WhereIsSample(path, steps);
  const text = data ?? SampleEvent(sample.source, trigger, collection);

  const ask = async (address: string, init?: RequestInit) => {
    try {
      const res = await fetch(`${base}${address}`, {
        credentials: "include",
        ...init,
      });
      const json = await res.json().catch(() => ({}));
      return res.ok
        ? { json }
        : { error: json?.errors?.[0]?.message || "That didn't work." };
    } catch {
      return { error: "Mzinga doesn't answer." };
    }
  };

  const tryIt = async () => {
    setResult(null);
    setNote("");
    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch {
      setNote("The sample data isn't valid JSON.");
      return;
    }
    setIsBusy(true);
    const { json, error } = await ask("/preview", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ expression, data: value }),
    });
    setIsBusy(false);
    setNote(error || "");
    setResult(json || null);
  };

  const fromLastRun = async () => {
    setIsBusy(true);
    setResult(null);
    const { json, error } = await ask(`/${id}/runs?limit=${RUNS_TO_LOOK_AT}`);
    let found: unknown;
    for (const run of (json?.docs || []) as RunSummary[]) {
      const answer = await ask(`/${id}/runs/${run.id}/data/${sample.source}`);
      if (answer.json && answer.json.data !== null) {
        found = answer.json.data;
        break;
      }
    }
    setIsBusy(false);
    if (found === undefined) {
      setNote(error || "None of the last runs has data for this place.");
      return;
    }
    setData(JSON.stringify(found, null, 2));
    setNote(
      sample.isItem
        ? "This is what the “For each” step got: leave one item of its list."
        : "",
    );
  };

  return (
    <div style={{ marginTop: 4 }}>
      <div style={{ display: "flex", gap: 16 }}>
        <button
          type="button"
          aria-expanded={isOpen}
          onClick={() => setIsOpen(!isOpen)}
          style={{
            background: "none",
            border: 0,
            padding: 0,
            color: "inherit",
            cursor: "pointer",
            textDecoration: "underline",
          }}
        >
          Try it
        </button>
        <a
          href={`${config.serverURL}${JSONATA_HELP_PATH}`}
          target="_blank"
          rel="noopener noreferrer"
        >
          Help for JSONata
        </a>
      </div>
      {isOpen && (
        <div
          data-try={path}
          style={{
            border: "1px solid var(--theme-elevation-150)",
            padding: 12,
            marginTop: 8,
          }}
        >
          <label htmlFor={`try-${path}`}>Sample data, as JSON</label>
          <textarea
            id={`try-${path}`}
            rows={Math.min(14, Math.max(4, text.split("\n").length))}
            value={text}
            onChange={(e) => setData(e.target.value)}
            style={{ width: "100%", fontFamily: "monospace" }}
          />
          <div style={row}>
            <Button
              buttonStyle="secondary"
              size="small"
              disabled={isBusy || !expression}
              onClick={() => void tryIt()}
            >
              Show the result
            </Button>
            {id && (
              <Button
                buttonStyle="secondary"
                size="small"
                disabled={isBusy}
                onClick={() => void fromLastRun()}
              >
                Take data of the last run
              </Button>
            )}
          </div>
          <div aria-live="polite">
            {isBusy && <p>One moment…</p>}
            {note && <p>{note}</p>}
            {result?.ok === false && (
              <p style={{ color: "var(--theme-error-500)", ...pre }}>
                {result.message}
              </p>
            )}
            {result?.ok === true &&
              (result.isEmpty ? (
                <p>No result: the expression finds nothing in this data.</p>
              ) : (
                <pre style={pre}>{JSON.stringify(result.result, null, 2)}</pre>
              ))}
          </div>
        </div>
      )}
    </div>
  );
};

export default JsonataTryIt;
