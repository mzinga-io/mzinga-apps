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
 * Generates a new signing secret for an event subscription through the
 * management API and shows it once. The previous secret keeps signing for
 * the grace period, so receivers can switch without missing events.
 */
const SigningSecretField: React.FC = () => {
  const config = useConfig();
  const { id } = useDocumentInfo();
  const [secret, setSecret] = useState<string | null>(null);
  const [graceHours, setGraceHours] = useState(DEFAULT_GRACE_HOURS);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  if (!id) {
    return (
      <div style={box}>
        <strong>Signing secret</strong>
        <p>Save the subscription first, then generate its secret here.</p>
      </div>
    );
  }

  const rotate = async () => {
    setBusy(true);
    setMessage(null);
    try {
      const res = await fetch(
        `${config.serverURL}${config.routes.api}/management/v1/event-subscriptions/${id}/rotate-secret`,
        {
          method: "POST",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ graceSeconds: graceHours * 3600 }),
        },
      );
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setMessage(json?.errors?.[0]?.message || "The request failed.");
        return;
      }
      setSecret(json.secret);
      setMessage(
        graceHours > 0
          ? `Secret version ${json.signing?.secretVersion} created. The previous secret also signs for ${graceHours} hour(s).`
          : `Secret version ${json.signing?.secretVersion} created. The previous secret no longer signs.`,
      );
    } catch {
      setMessage("The request failed.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={box}>
      <strong>Signing secret</strong>
      {secret ? (
        <div role="status">
          <p>
            Copy this secret now and configure it in the receiver. It is shown
            only once.
          </p>
          <input
            readOnly
            value={secret}
            onFocus={(e) => e.target.select()}
            style={{ width: "100%", fontFamily: "monospace" }}
          />
        </div>
      ) : (
        <p>
          Secrets are stored encrypted and never shown again. Generate a new one
          to configure a receiver.
        </p>
      )}
      <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
        <label>
          Previous secret valid for{" "}
          <input
            type="number"
            min={0}
            max={168}
            value={graceHours}
            onChange={(e) => setGraceHours(Number(e.target.value) || 0)}
            style={{ width: 64 }}
          />{" "}
          hour(s)
        </label>
        <Button buttonStyle="secondary" disabled={busy} onClick={rotate}>
          Generate new secret
        </Button>
      </div>
      {message && <p role="status">{message}</p>}
    </div>
  );
};

export default SigningSecretField;
