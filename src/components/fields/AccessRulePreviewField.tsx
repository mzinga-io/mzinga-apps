import { Button } from "mzinga/components/elements";
import { reduceFieldsToValues, useAllFormFields } from "mzinga/components/forms";
import { useConfig, useDocumentInfo } from "mzinga/components/utilities";
import React, { useState } from "react";

type Change = {
  field?: string;
  operation: string;
  caller: string;
  before?: { result: string };
  after: { result: string };
};

const callerLabel = (caller: string) =>
  caller === "_anonymous" ? "anonymous" : caller;

/**
 * "Preview" on an access rule: asks the server what the rule, as currently
 * edited, would change in the permissions matrix (nothing is saved).
 */
const AccessRulePreviewField: React.FC = () => {
  const [fields] = useAllFormFields();
  const { id } = useDocumentInfo();
  const {
    routes: { api },
    serverURL,
  } = useConfig();
  const [changes, setChanges] = useState<Change[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const run = async () => {
    setLoading(true);
    setError(null);
    setChanges(null);
    try {
      const values = reduceFieldsToValues(fields, true);
      const res = await fetch(`${serverURL}${api}/access-rules/preview`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...values, ...(id ? { id } : {}) }),
      });
      const body = await res.json();
      if (!res.ok) {
        throw new Error(body?.errors?.[0]?.message || res.statusText);
      }
      setChanges(body.changes || []);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="field-type" style={{ marginBottom: "2rem" }}>
      <Button buttonStyle="secondary" onClick={run} disabled={loading}>
        {loading ? "Computing…" : "Preview the effect"}
      </Button>
      {error && <p style={{ color: "var(--theme-error-500)" }}>{error}</p>}
      {changes && !changes.length && (
        <p>No change: the code already gives this result, or no role is affected.</p>
      )}
      {changes && changes.length > 0 && (
        <table style={{ borderCollapse: "collapse", fontSize: "0.85rem" }}>
          <thead>
            <tr>
              <th style={{ textAlign: "left", paddingRight: "1rem" }}>Operation</th>
              <th style={{ textAlign: "left", paddingRight: "1rem" }}>Caller</th>
              <th style={{ textAlign: "left", paddingRight: "1rem" }}>Before</th>
              <th style={{ textAlign: "left" }}>After</th>
            </tr>
          </thead>
          <tbody>
            {changes.map((c, i) => (
              <tr key={i}>
                <td style={{ paddingRight: "1rem" }}>
                  {c.field ? `${c.field} · ` : ""}
                  {c.operation}
                </td>
                <td style={{ paddingRight: "1rem" }}>{callerLabel(c.caller)}</td>
                <td style={{ paddingRight: "1rem" }}>{c.before?.result || "—"}</td>
                <td>{c.after.result}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
};

export default AccessRulePreviewField;
