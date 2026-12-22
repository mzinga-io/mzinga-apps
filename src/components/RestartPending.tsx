import { Button } from "mzinga/components/elements";
import { useConfig } from "mzinga/components/utilities";
import React, { useCallback, useEffect, useState } from "react";
import { createUseStyles } from "react-jss";
import {
  DescribePendingRestart,
  type PendingRestart,
} from "../customizations/DefinitionStatus";

const POLL_MS = 10_000;

const useStyles = createUseStyles({
  banner: {
    border: "1px solid var(--theme-warning-500, #d08c00)",
    background: "var(--theme-warning-100, #fff6e0)",
    color: "var(--theme-text, inherit)",
    borderRadius: 4,
    padding: "12px 16px",
    margin: "0 0 24px 0",
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 16,
    "& p": { margin: 0 },
    "& ul": { margin: "4px 0", paddingLeft: 20 },
    "& button": { margin: 0, flexShrink: 0 },
  },
});

type Status = { pendingRestart: PendingRestart[]; restartSupported: boolean };

/**
 * LR3: lists the custom entity definitions that wait for a restart (auth,
 * upload, extends) and, when the chart allows it, restarts the instances.
 * Shown to admins only: the instances endpoint refuses everyone else.
 */
const RestartPending: React.FC = () => {
  const config = useConfig();
  const classes = useStyles();
  const [status, setStatus] = useState<Status | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const base = config?.serverURL
    ? `${config.serverURL}${config.routes.api}/management/v1/instances`
    : null;

  const refresh = useCallback(async () => {
    if (!base) return;
    const response = await fetch(base, { credentials: "include" }).catch(
      () => null,
    );
    if (!response?.ok) {
      setStatus(null);
      return;
    }
    const body = await response.json().catch(() => null);
    setStatus(body);
    if (body && !body.pendingRestart?.length) {
      setMessage(null);
    }
  }, [base]);

  useEffect(() => {
    void refresh();
    const timer = setInterval(() => void refresh(), POLL_MS);
    return () => clearInterval(timer);
  }, [refresh]);

  const restart = async () => {
    setBusy(true);
    const response = await fetch(`${base}/restart`, {
      method: "POST",
      credentials: "include",
    }).catch(() => null);
    setBusy(false);
    if (response?.status === 202) {
      setMessage(
        "Rolling restart started: instances are replaced one at a time. This message goes away when every instance runs the new definitions.",
      );
    } else if (response?.status === 501) {
      setMessage(
        "This installation can't restart itself: restart the Mzinga Deployments by hand.",
      );
    } else {
      setMessage("The restart failed. Check the audit log for details.");
    }
  };

  const pending = status?.pendingRestart || [];
  if (!pending.length) {
    return null;
  }
  return (
    <div className={classes.banner} role="status">
      <div>
        <p>
          {pending.length === 1
            ? "One custom entity change takes effect after a restart:"
            : `${pending.length} custom entity changes take effect after a restart:`}
        </p>
        <ul>
          {pending.map((p) => (
            <li key={p.slug}>
              <strong>{p.slug}</strong>: {DescribePendingRestart(p)}
            </li>
          ))}
        </ul>
        {message && <p>{message}</p>}
        {!status.restartSupported && !message && (
          <p>Restart the Mzinga Deployments by hand to apply them.</p>
        )}
      </div>
      {status.restartSupported && (
        <Button onClick={restart} disabled={busy}>
          Restart now
        </Button>
      )}
    </div>
  );
};

export default RestartPending;
