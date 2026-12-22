import { Button } from "mzinga/components/elements";
import { useConfig } from "mzinga/components/utilities";
import React, { useCallback, useEffect, useState } from "react";
import { createUseStyles } from "react-jss";

const useStyles = createUseStyles({
  panel: {
    margin: "0 0 24px 0",
    "& summary": { cursor: "pointer" },
    "& ul": { listStyle: "none", margin: "8px 0 0 0", padding: 0 },
    "& li": {
      display: "flex",
      alignItems: "center",
      justifyContent: "space-between",
      gap: 16,
      padding: "6px 0",
      borderTop: "1px solid var(--theme-elevation-100, #eee)",
    },
    "& button": { margin: 0, flexShrink: 0 },
  },
});

type Deleted = {
  slug: string;
  name: string;
  extends: string | null;
  deletedAt: string;
  deletedBy: string | null;
};

/**
 * Definitions deleted from Custom Entities, kept in the audit log, each with
 * a restore button. Admins only: the endpoint refuses everyone else.
 */
const DeletedDefinitions: React.FC = () => {
  const config = useConfig();
  const classes = useStyles();
  const [deleted, setDeleted] = useState<Deleted[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const base = config?.serverURL
    ? `${config.serverURL}${config.routes.api}/management/v1/entities`
    : null;

  const refresh = useCallback(async () => {
    if (!base) return;
    const response = await fetch(`${base}/deleted`, {
      credentials: "include",
    }).catch(() => null);
    const body = response?.ok ? await response.json().catch(() => null) : null;
    setDeleted(body?.docs || []);
  }, [base]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const restore = async (slug: string) => {
    setBusy(slug);
    setError(null);
    const response = await fetch(
      `${base}/${encodeURIComponent(slug)}/restore`,
      { method: "POST", credentials: "include" },
    ).catch(() => null);
    if (response?.ok) {
      // The list above, the navigation and the restart message all change.
      window.location.reload();
      return;
    }
    const body = await response?.json().catch(() => null);
    setBusy(null);
    setError(
      `"${slug}" could not be restored: ${body?.errors?.[0]?.message || "the request failed"}`,
    );
  };

  if (!deleted.length) {
    return null;
  }
  return (
    <details className={classes.panel}>
      <summary>Deleted definitions ({deleted.length})</summary>
      {error && <p role="alert">{error}</p>}
      <ul>
        {deleted.map((d) => (
          <li key={d.slug}>
            <span>
              <strong>{d.slug}</strong>
              {d.extends ? ` (extension of ${d.extends})` : ""}, deleted{" "}
              {new Date(d.deletedAt).toLocaleString()}
              {d.deletedBy ? ` by ${d.deletedBy}` : ""}
            </span>
            <Button
              buttonStyle="secondary"
              size="small"
              onClick={() => restore(d.slug)}
              disabled={busy !== null}
            >
              Restore
            </Button>
          </li>
        ))}
      </ul>
    </details>
  );
};

export default DeletedDefinitions;
