import { DefaultTemplate } from "mzinga/components/templates";
import { Gutter } from "mzinga/components/elements";
import { useStepNav } from "mzinga/components/hooks";
import { useAuth, useConfig } from "mzinga/components/utilities";
import React, { useEffect, useMemo, useState } from "react";
import { createUseStyles } from "react-jss";
import HelpLink from "../HelpLink";
import type {
  Cell,
  MatrixCollection,
  MatrixRole,
  PermissionsMatrixResult,
  Row,
} from "../../utils/PermissionsMatrix";

const useStyles = createUseStyles({
  intro: { maxWidth: "60rem", marginBottom: "1.5rem" },
  controls: {
    display: "flex",
    gap: "1rem",
    alignItems: "center",
    marginBottom: "1rem",
    flexWrap: "wrap",
    "& select, & input": {
      padding: "0.4rem 0.6rem",
      border: "1px solid var(--theme-elevation-150)",
      background: "var(--theme-input-bg)",
      color: "var(--theme-text)",
    },
  },
  legend: {
    display: "flex",
    gap: "1.25rem",
    flexWrap: "wrap",
    marginBottom: "1rem",
    fontSize: "0.85rem",
  },
  // Scrolls by itself, also down: a sticky header only works inside of it.
  wrapper: {
    overflow: "auto",
    maxHeight: "max(20rem, calc(100vh - 8rem))",
  },
  table: {
    borderCollapse: "collapse",
    width: "100%",
    fontSize: "0.85rem",
    "& th, & td": {
      border: "1px solid var(--theme-elevation-100)",
      padding: "0.3rem 0.5rem",
      textAlign: "left",
      verticalAlign: "top",
    },
    "& thead th": {
      position: "sticky",
      top: 0,
      zIndex: 1,
      background: "var(--theme-elevation-50)",
      // The collapsed borders scroll away with the rows.
      boxShadow: "inset 0 -1px 0 var(--theme-elevation-150)",
      whiteSpace: "nowrap",
    },
  },
  collectionRow: {
    background: "var(--theme-elevation-50)",
    "& button": {
      marginLeft: "0.75rem",
      background: "none",
      border: "none",
      color: "var(--theme-success-500)",
      cursor: "pointer",
      padding: 0,
    },
  },
  kind: {
    marginLeft: "0.5rem",
    fontSize: "0.75rem",
    color: "var(--theme-elevation-500)",
  },
  field: { paddingLeft: "1.5rem !important", color: "var(--theme-elevation-700)" },
  allowed: { color: "var(--theme-success-600)" },
  denied: { color: "var(--theme-error-500)" },
  filtered: { color: "var(--theme-warning-600)", cursor: "help" },
  inherit: { color: "var(--theme-elevation-400)" },
  error: { color: "var(--theme-error-700)", cursor: "help" },
  unknown: { color: "var(--theme-error-500)" },
  rule: { color: "var(--theme-elevation-600)", fontWeight: 600 },
});

const SYMBOLS: Record<Cell["result"], string> = {
  allowed: "✓ allowed",
  denied: "✗ denied",
  filtered: "◐ filtered",
  inherit: "↑ inherits",
  error: "! error",
};

const OPERATION_LABELS: Record<string, string> = {
  create: "create",
  read: "read",
  update: "update",
  delete: "delete",
  readVersions: "read versions",
  unlock: "unlock",
};

const describeResult = (cell: Cell): string | undefined => {
  if (cell.result === "filtered") {
    return `Only records matching:\n${JSON.stringify(cell.where, null, 2)}`;
  }
  if (cell.result === "error") {
    return cell.error;
  }
  if (cell.result === "inherit") {
    return "No rule on this field: it follows the collection.";
  }
  return undefined;
};

const describe = (cell: Cell): string | undefined => {
  const rules = (cell.restrictedBy || []).map(
    (r) => `Access rule "${r.description || r.key}" (${r.effect})`,
  );
  const text = [describeResult(cell), ...rules].filter(Boolean).join("\n");
  return text || undefined;
};

const CellView: React.FC<{ cell?: Cell; classes: Record<string, string> }> = ({
  cell,
  classes,
}) => {
  if (!cell) {
    return <td />;
  }
  return (
    <td className={classes[cell.result]} title={describe(cell)}>
      {SYMBOLS[cell.result]}
      {cell.restrictedBy?.length ? <sup className={classes.rule}> rule</sup> : null}
    </td>
  );
};

const RowCells: React.FC<{
  row?: Row;
  columns: string[];
  classes: Record<string, string>;
}> = ({ row, columns, classes }) => (
  <>
    {columns.map((key) => (
      <CellView key={key} cell={row?.[key]} classes={classes} />
    ))}
  </>
);

const roleTitle = (role: MatrixRole): string =>
  [
    `${role.users} user(s), ${role.apiClients} API client(s)`,
    role.builtIn ? "built-in role" : undefined,
    role.known ? undefined : "used by a custom entity but missing from Admin > Roles",
  ]
    .filter(Boolean)
    .join("; ");

const CollectionRows: React.FC<{
  collection: MatrixCollection;
  columns: string[];
  classes: Record<string, string>;
}> = ({ collection, columns, classes }) => {
  const [open, setOpen] = useState(false);
  const operations = Object.entries(collection.operations);
  return (
    <>
      <tr className={classes.collectionRow}>
        <th colSpan={columns.length + 1}>
          {collection.label}
          <span className={classes.kind}>
            {collection.slug} · {collection.kind}
          </span>
          {collection.fields.length > 0 && (
            <button type="button" onClick={() => setOpen(!open)}>
              {open ? "Hide fields" : `Show fields (${collection.fields.length})`}
            </button>
          )}
        </th>
      </tr>
      {operations.map(([operation, row]) => (
        <tr key={operation}>
          <td>{OPERATION_LABELS[operation] || operation}</td>
          <RowCells row={row} columns={columns} classes={classes} />
        </tr>
      ))}
      {open &&
        collection.fields.flatMap((field) =>
          Object.entries(field.operations).map(([operation, row]) => (
            <tr key={`${field.path}.${operation}`}>
              <td className={classes.field}>
                {field.path} · {OPERATION_LABELS[operation] || operation}
              </td>
              <RowCells row={row} columns={columns} classes={classes} />
            </tr>
          )),
        )}
    </>
  );
};

/**
 * Admin > Permissions: what each role can do in every collection, computed
 * by the server from the running configuration (GET /api/admin/permissions).
 * Read-only.
 */
const PermissionsView: React.FC = () => {
  const classes = useStyles();
  const { user } = useAuth();
  const {
    routes: { api },
    serverURL,
  } = useConfig();
  const { setStepNav } = useStepNav();
  const [matrix, setMatrix] = useState<PermissionsMatrixResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [role, setRole] = useState("");
  const [search, setSearch] = useState("");
  const isAdmin = Boolean(
    (user?.roles as string[] | undefined)?.includes("admin"),
  );

  useEffect(() => {
    setStepNav([{ label: "Permissions" }]);
  }, [setStepNav]);

  useEffect(() => {
    if (!isAdmin) {
      return;
    }
    let cancelled = false;
    fetch(`${serverURL}${api}/admin/permissions`, { credentials: "include" })
      .then(async (res) => {
        const body = await res.json();
        if (!res.ok) {
          throw new Error(body?.errors?.[0]?.message || res.statusText);
        }
        return body as PermissionsMatrixResult;
      })
      .then((body) => !cancelled && setMatrix(body))
      .catch((e) => !cancelled && setError(e.message));
    return () => {
      cancelled = true;
    };
  }, [serverURL, api, isAdmin]);

  const roles = useMemo(
    () => (matrix?.roles || []).filter((r) => !role || r.id === role),
    [matrix, role],
  );
  const collections = useMemo(() => {
    const term = search.trim().toLowerCase();
    return (matrix?.collections || []).filter(
      (c) =>
        !term ||
        c.slug.toLowerCase().includes(term) ||
        c.label.toLowerCase().includes(term),
    );
  }, [matrix, search]);

  if (!isAdmin) {
    return (
      <DefaultTemplate>
        <Gutter>
          <h1>Permissions</h1>
          <p>Only admins can see this page.</p>
        </Gutter>
      </DefaultTemplate>
    );
  }

  const columns = [matrix?.anonymousKey || "_anonymous", ...roles.map((r) => r.id)];

  return (
    <DefaultTemplate>
      <Gutter>
        <h1>Permissions</h1>
        <p className={classes.intro}>
          What each role can do, computed from the running configuration:
          the access rules in code and in the custom entity definitions. Each
          column is a user with only that role. Read-only. A filtered cell
          means the role sees or changes only the matching records (hover for
          the filter); rules that depend on the record, such as &quot;own
          records&quot;, show up as filtered. Cells marked &quot;rule&quot;
          are restricted by an access rule (Admin &gt; Access rules); hover
          for details.
        </p>
        <HelpLink page="permissions" />
        {matrix && (
          <p>
            {matrix.rules} access rule(s) applied.
          </p>
        )}
        {error && <p className={classes.denied}>{error}</p>}
        {!matrix && !error && <p>Loading…</p>}
        {matrix && (
          <>
            <div className={classes.controls}>
              <label>
                Role{" "}
                <select value={role} onChange={(e) => setRole(e.target.value)}>
                  <option value="">All roles</option>
                  {matrix.roles.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.label}
                    </option>
                  ))}
                </select>
              </label>
              <input
                type="search"
                placeholder="Filter collections"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>
            <div className={classes.legend}>
              {Object.entries(SYMBOLS).map(([key, label]) => (
                <span key={key} className={classes[key]}>
                  {label}
                </span>
              ))}
            </div>
            <div
              aria-label="Permissions"
              className={classes.wrapper}
              role="region"
              // To scroll it with the keyboard too.
              tabIndex={0}
            >
              <table className={classes.table}>
                <thead>
                  <tr>
                    <th>Operation</th>
                    <th title="Requests without a user">Anonymous</th>
                    {roles.map((r) => (
                      <th
                        key={r.id}
                        title={roleTitle(r)}
                        className={r.known ? undefined : classes.unknown}
                      >
                        {r.label}
                        {r.known ? "" : " (missing)"}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {collections.map((c) => (
                    <CollectionRows
                      key={c.slug}
                      collection={c}
                      columns={columns}
                      classes={classes}
                    />
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </Gutter>
    </DefaultTemplate>
  );
};

export default PermissionsView;
