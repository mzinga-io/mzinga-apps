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
