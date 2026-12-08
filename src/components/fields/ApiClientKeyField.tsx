import { Button } from "mzinga/components/elements";
import { useConfig, useDocumentInfo } from "mzinga/components/utilities";
import React, { useState } from "react";

const DEFAULT_GRACE_HOURS = 24;

const box: React.CSSProperties = {
  border: "1px solid var(--theme-elevation-150)",
  padding: "16px",
  marginBottom: "24px",
};

/**
 * Generates, rotates or revokes an API client's key through the collection's
 * endpoints. A new key is shown once; the server keeps only a hash.
 */
const ApiClientKeyField: React.FC = () => {
  const config = useConfig();
  const { id } = useDocumentInfo();
  const [key, setKey] = useState<string | null>(null);
  const [graceHours, setGraceHours] = useState(DEFAULT_GRACE_HOURS);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  if (!id) {
    return (
      <div style={box}>
        <strong>Key</strong>
        <p>Save the API client first, then generate its key here.</p>
      </div>
    );
  }
  const base = `${config.serverURL}${config.routes.api}/api-clients/${id}`;

  const call = async (action: "rotate" | "revoke") => {
    setBusy(true);
    setMessage(null);
    setCopied(false);
    try {
      const res = await fetch(`${base}/${action}`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(action === "rotate" ? { graceHours } : {}),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setMessage(json?.errors?.[0]?.message || "The request failed.");
        return;
      }
      if (action === "rotate") {
        setKey(json.key);
        setMessage(
          json.previousKeyValidUntil
            ? `New key created. The previous key works until ${new Date(json.previousKeyValidUntil).toLocaleString()}.`
            : "New key created.",
        );
      } else {
        setKey(null);
        setMessage("The key was revoked. Reload the page to see the change.");
      }
    } catch {
      setMessage("The request failed.");
    } finally {
      setBusy(false);
    }
  };

  const copy = async () => {
    if (key && navigator?.clipboard) {
      await navigator.clipboard.writeText(key);
      setCopied(true);
    }
  };

  return (
    <div style={box}>
      <strong>Key</strong>
      {key ? (
        <div role="status">
          <p>
            Copy this key now. It is shown only once and can&apos;t be retrieved
            later.
          </p>
          <input
            readOnly
            value={key}
            onFocus={(e) => e.target.select()}
            style={{ width: "100%", fontFamily: "monospace" }}
            aria-label="New API key"
          />
          <Button buttonStyle="secondary" size="small" onClick={copy}>
            {copied ? "Copied" : "Copy"}
          </Button>
        </div>
      ) : (
        <p>
          Requests send <code>Authorization: api-clients API-Key &lt;key&gt;</code>.
          Generating a new key replaces the current one.
        </p>
      )}
      <label>
        Keep the previous key working for{" "}
        <input
          type="number"
          min={0}
          max={168}
          value={graceHours}
          onChange={(e) => setGraceHours(Number(e.target.value))}
          style={{ width: "5em" }}
        />{" "}
        hours (0 revokes it at once)
      </label>
      <div>
        <Button
          buttonStyle="primary"
          size="small"
          disabled={busy}
          onClick={() => call("rotate")}
        >
          Generate new key
        </Button>
        <Button
          buttonStyle="error"
          size="small"
          disabled={busy}
          onClick={() => {
            if (window.confirm("Revoke the key? Applications using it stop working at once.")) {
              call("revoke");
            }
          }}
        >
          Revoke key
        </Button>
      </div>
      {message && <p role="alert">{message}</p>}
    </div>
  );
};

export default ApiClientKeyField;
