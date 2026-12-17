import type { ServedDefinition } from "./CustomEntitiesSync";
import { StoredDefinitionHash } from "./DefinitionConfig";
import { NeedsRestart } from "./LiveCustomEntities";

// No server-only imports: the customEntities collection uses this module.

/**
 * Where a custom entity definition stands (LR3):
 * - `applied`: every running instance serves this version;
 * - `pending`: registered at runtime, not on every instance yet (seconds);
 * - `pendingRestart`: needs a restart (auth, upload, extends, or in the
 *   startup config);
 * - `draft`: not published;
 * - `unknown`: no instance reports (heartbeat unavailable).
 */
export type DefinitionState =
  "applied" | "pending" | "pendingRestart" | "draft" | "unknown";

export type InstanceDefinitions = {
  definitions?: Record<string, ServedDefinition>;
};

export type PendingRestart = {
  slug: string;
  change: "added" | "changed" | "removed";
};

/** A published definition as the status needs it. */
export type DefinitionVersion = {
  slug: string;
  hash: string;
  needsRestart: boolean;
};

export const ToDefinitionVersion = (doc: any): DefinitionVersion | null => {
  const json = doc?.jsonDefinition?.json;
  const slug = json?.slug || doc?.slug;
  if (!json || typeof json !== "object" || !slug) {
    return null;
  }
  return {
    slug,
    hash: StoredDefinitionHash(json, slug),
    needsRestart: NeedsRestart(json),
  };
};

const ServedFromStartup = (slug: string, instances: InstanceDefinitions[]) =>
  instances.some((i) => i.definitions?.[slug] && !i.definitions[slug].live);

export const StateOf = (
  version: DefinitionVersion,
  instances: InstanceDefinitions[],
): DefinitionState => {
  if (!instances.length) {
    return "unknown";
  }
  if (
    instances.every((i) => i.definitions?.[version.slug]?.hash === version.hash)
  ) {
    return "applied";
  }
  return version.needsRestart || ServedFromStartup(version.slug, instances)
    ? "pendingRestart"
    : "pending";
};

/**
 * Definitions that wait for a restart: published ones not served everywhere
 * that need a restart, and removed ones that instances still serve from
 * their startup config.
 */
export const PendingRestarts = (
  versions: DefinitionVersion[],
  instances: InstanceDefinitions[],
): PendingRestart[] => {
  const result: PendingRestart[] = [];
  const current = new Set(versions.map((v) => v.slug));
  for (const version of versions) {
    if (StateOf(version, instances) !== "pendingRestart") {
      continue;
    }
    const servedSomewhere = instances.some(
      (i) => i.definitions?.[version.slug],
    );
    result.push({
      slug: version.slug,
      change: servedSomewhere ? "changed" : "added",
    });
  }
  const removed = new Set<string>();
  for (const instance of instances) {
    for (const [slug, served] of Object.entries(instance.definitions || {})) {
      if (!served.live && !current.has(slug)) {
        removed.add(slug);
      }
    }
  }
  removed.forEach((slug) => result.push({ slug, change: "removed" }));
  return result.sort((a, b) => a.slug.localeCompare(b.slug));
};
