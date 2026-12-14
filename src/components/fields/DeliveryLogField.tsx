import { Button } from "mzinga/components/elements";
import { useConfig, useDocumentInfo } from "mzinga/components/utilities";
import React, { useCallback, useEffect, useState } from "react";

type Delivery = {
  eventId: string;
  type: string;
  subject: string | null;
  createdAt: string | null;
  status?: string;
  attempts?: number;
  lastStatusCode?: number | null;
  lastError?: string | null;
  lastLatencyMs?: number | null;
};

const box: React.CSSProperties = {
  border: "1px solid var(--theme-elevation-150)",
  padding: "16px",
  marginBottom: "24px",
};
const cell: React.CSSProperties = {
  padding: "4px 8px",
  borderBottom: "1px solid var(--theme-elevation-100)",
  textAlign: "left",
  verticalAlign: "top",
};

/**
 * Delivery log of an event subscription (outbox), with replay of dead
 * deliveries, through the management API.
 */
const DeliveryLogField: React.FC = () => {
  const config = useConfig();
  const { id } = useDocumentInfo();
  const [rows, setRows] = useState<Delivery[]>([]);
  const [status, setStatus] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const base = `${config.serverURL}${config.routes.api}/management/v1`;

  const load = useCallback(async () => {
    if (!id) return;
    setBusy(true);
    try {
      const query = new URLSearchParams({ limit: "25" });
      if (status) query.set("status", status);
      const res = await fetch(
        `${base}/event-subscriptions/${id}/deliveries?${query}`,
        { credentials: "include" },
      );
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setMessage(json?.errors?.[0]?.message || "The log couldn't be loaded.");
        return;
      }
      setRows(json.docs || []);
      setMessage(null);
    } catch {
      setMessage("The log couldn't be loaded.");
    } finally {
      setBusy(false);
    }
  }, [base, id, status]);

  useEffect(() => {
    load();
  }, [load]);

  if (!id) {
    return (
      <div style={box}>
        <strong>Deliveries</strong>
        <p>Save the subscription first.</p>
      </div>
    );
  }

  const replayDead = async () => {
    setBusy(true);
    try {
      const res = await fetch(
        `${base}/event-subscriptions/${id}/deliveries/replay`,
        {
          method: "POST",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
          body: "{}",
        },
      );
      const json = await res.json().catch(() => ({}));
      setMessage(
        res.ok
          ? `${json.replayed} dead deliveries queued again.`
          : json?.errors?.[0]?.message || "The replay failed.",
      );
      await load();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={box}>
      <strong>Deliveries</strong>
      <p style={{ marginTop: 4 }}>
        Only v2 subscriptions go through the outbox and appear here.
      </p>
      <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
        <select value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">All</option>
          <option value="pending">Pending</option>
          <option value="delivered">Delivered</option>
          <option value="dead">Dead</option>
          <option value="cancelled">Cancelled</option>
        </select>
        <Button buttonStyle="secondary" disabled={busy} onClick={load}>
          Refresh
        </Button>
        <Button buttonStyle="secondary" disabled={busy} onClick={replayDead}>
          Replay dead deliveries
        </Button>
      </div>
      {message && <p role="status">{message}</p>}
      {rows.length ? (
        <table style={{ width: "100%", borderCollapse: "collapse" }}>
          <thead>
            <tr>
              <th style={cell}>Time</th>
              <th style={cell}>Event</th>
              <th style={cell}>Status</th>
              <th style={cell}>Attempts</th>
              <th style={cell}>Response</th>
              <th style={cell}>Latency</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.eventId}>
                <td style={cell}>
                  {r.createdAt ? new Date(r.createdAt).toLocaleString() : ""}
                </td>
                <td style={cell}>
                  <div>{r.subject || r.type}</div>
                  <code style={{ fontSize: "0.8em" }}>{r.eventId}</code>
                </td>
                <td style={cell}>{r.status}</td>
                <td style={cell}>{r.attempts ?? ""}</td>
                <td style={cell}>
                  {r.lastStatusCode ?? ""}
                  {r.lastError ? <div>{r.lastError}</div> : null}
                </td>
                <td style={cell}>
                  {r.lastLatencyMs != null ? `${r.lastLatencyMs} ms` : ""}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        !message && <p>No deliveries yet.</p>
      )}
    </div>
  );
};

export default DeliveryLogField;
