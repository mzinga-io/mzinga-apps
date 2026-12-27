import ReactSelect from "mzinga/dist/admin/components/elements/ReactSelect";
import { useConfig, useSearchParams } from "mzinga/components/utilities";
import React, { useEffect, useMemo, useRef } from "react";
import { createUseStyles } from "react-jss";
import { useLocation, useNavigate } from "react-router";
import {
  AUDIT_ACTION_GROUPS,
  AuditSearch,
  ReadAuditFilters,
} from "../audit/AuditFilters";
import type { AuditFilterValues } from "../audit/AuditFilters";

const NOT_AUDITED = new Set([
  "admin-instances",
  "audit-log",
  "payload-migrations",
  "payload-preferences",
]);

const useStyles = createUseStyles({
  filters: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "flex-end",
    gap: "16px 24px",
    margin: "0 0 24px 0",
  },
  select: { flex: "1 1 260px", minWidth: 0 },
  label: { display: "block", marginBottom: 6 },
  checkbox: {
    display: "flex",
    alignItems: "center",
    gap: 8,
    minHeight: 40,
    cursor: "pointer",
    "& input": { width: 18, height: 18, margin: 0 },
  },
});

/** How long after opening the list core may still write the first address back. */
const SETTLING_MS = 5_000;

type Option = { label: string; value: string };

const text = (label: unknown): string => {
  if (typeof label === "string") return label;
  const byLanguage = label as Record<string, string> | undefined;
  return byLanguage?.en || Object.values(byLanguage || {})[0] || "";
};

const pick = (options: Option[], values: string[]): Option[] =>
  // A value from an address that isn't in the list is shown as it is.
  values.map(
    (value) =>
      options.find((option) => option.value === value) || {
        label: value,
        value,
      },
  );

/** Above the audit log: by collection, by type of operation, administration only (AO7). */
const AuditLogFilters: React.FC = () => {
  const classes = useStyles();
  const { collections } = useConfig();
  const params = useSearchParams() as Record<string, unknown>;
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const filters = ReadAuditFilters(params.where);

  const collectionOptions = useMemo<Option[]>(
    () =>
      collections
        .filter(({ slug }) => !NOT_AUDITED.has(slug))
        .map(({ labels, slug }) => ({
          label: text(labels?.plural) || slug,
          value: slug,
        }))
        .sort((a, b) => a.label.localeCompare(b.label)),
    [collections],
  );
  const actionGroups = AUDIT_ACTION_GROUPS.map(({ actions, label }) => ({
    label,
    options: actions.map((value) => ({ label: value, value })),
  }));

  const openedAt = useRef(Date.now());
  const chosen = useRef<AuditFilterValues | null>(null);
  const current = JSON.stringify(filters);

  const apply = (change: Partial<AuditFilterValues>) => {
    const next = { ...filters, ...change };
    chosen.current = Date.now() - openedAt.current < SETTLING_MS ? next : null;
    navigate(`${pathname}${AuditSearch(params, next)}`);
  };

  // Half a second after an address with filters is opened, core's filter
  // builder writes it back, over a choice made in between: choose again, once.
  useEffect(() => {
    const wanted = chosen.current;
    if (!wanted || current === JSON.stringify(wanted)) {
      return;
    }
    chosen.current = null;
    if (Date.now() - openedAt.current < SETTLING_MS) {
      navigate(`${pathname}${AuditSearch(params, wanted)}`, { replace: true });
    }
    // Only when the filters in the address change
  }, [current]);

  const valuesOf = (selected: Option[] | null) =>
    (selected || []).map(({ value }) => value);

  return (
    <div className={classes.filters}>
      <div className={classes.select}>
        <label className={classes.label} htmlFor="audit-filter-collections">
          Collections
        </label>
        <ReactSelect
          inputId="audit-filter-collections"
          isMulti
          onChange={(selected) => apply({ collections: valuesOf(selected) })}
          options={collectionOptions}
          placeholder="All collections"
          value={pick(collectionOptions, filters.collections)}
        />
      </div>
      <div className={classes.select}>
        <label className={classes.label} htmlFor="audit-filter-actions">
          Type of operation
        </label>
        <ReactSelect
          inputId="audit-filter-actions"
          isMulti
          onChange={(selected) => apply({ actions: valuesOf(selected) })}
          options={actionGroups}
          placeholder="All operations"
          value={pick(
            actionGroups.flatMap(({ options }) => options),
            filters.actions,
          )}
        />
      </div>
      <label className={classes.checkbox}>
        <input
          checked={filters.administration}
          onChange={({ target }) => apply({ administration: target.checked })}
          type="checkbox"
        />
        Administration only
      </label>
    </div>
  );
};

export default AuditLogFilters;
