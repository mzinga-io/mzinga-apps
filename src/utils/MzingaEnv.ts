/**
 * Mzinga 2.0 (Phase 8b): the `MZINGA_*` variable names are the documented
 * ones, the `PAYLOAD_*` names keep working. Apps code reads the `PAYLOAD_*`
 * names, so each `MZINGA_<name>` is copied to `PAYLOAD_<name>`: when both are
 * set, the `MZINGA_*` value wins (as in core), with a warning if they differ.
 */
export type EnvAliasResult = {
  /** `PAYLOAD_*` names filled from their `MZINGA_*` counterpart. */
  aliased: string[];
  /** Names set both ways with different values (the `MZINGA_*` value is used). */
  conflicts: string[];
};

export const MZINGA_PREFIX = "MZINGA_";
export const PAYLOAD_PREFIX = "PAYLOAD_";

export const ApplyMzingaEnvAliases = (
  env: Record<string, string | undefined> = process.env,
): EnvAliasResult => {
  const result: EnvAliasResult = { aliased: [], conflicts: [] };
  for (const name of Object.keys(env)) {
    if (!name.startsWith(MZINGA_PREFIX)) {
      continue;
    }
    const value = env[name];
    if (value === undefined || value === "") {
      continue;
    }
    const legacyName = PAYLOAD_PREFIX + name.slice(MZINGA_PREFIX.length);
    const legacyValue = env[legacyName];
    if (legacyValue !== undefined && legacyValue !== "" && legacyValue !== value) {
      result.conflicts.push(name);
    }
    if (legacyValue !== value) {
      env[legacyName] = value;
      result.aliased.push(legacyName);
    }
  }
  return result;
};

/**
 * The set of deprecated names already reported, shared by core's env helpers
 * (`mzinga/dist/utilities/env`) and the plugins through this global symbol.
 */
export const DEPRECATION_WARNINGS_KEY = Symbol.for("mzinga.deprecatedEnvWarnings");

/**
 * Marks the `PAYLOAD_*` names this module filled in as already reported, so
 * core's startup check doesn't call them deprecated: the deployment set the
 * `MZINGA_*` name. A `PAYLOAD_*` name the deployment set itself still warns.
 */
export const MarkAliasesReported = (
  names: string[],
  store: Record<symbol, Set<string> | undefined> = globalThis as any,
): void => {
  const reported =
    store[DEPRECATION_WARNINGS_KEY] ?? (store[DEPRECATION_WARNINGS_KEY] = new Set());
  names.forEach((name) => reported.add(name));
};
