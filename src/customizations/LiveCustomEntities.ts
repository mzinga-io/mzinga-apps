import type { CollectionConfig, Field } from "mzinga/types";
import type { CollectionConfigWithExtends } from "../types";

/** Env flag that turns live registration off (every custom entity in the startup config, as in 1.x). */
export const LIVE_REGISTRATION_ENV = "CUSTOM_ENTITIES_LIVE_REGISTRATION";

/** Live registration is on unless the env flag is "false" or "0". */
export const IsLiveRegistrationEnabled = (
  env: Record<string, string | undefined> = {},
): boolean => {
  const value = (env[LIVE_REGISTRATION_ENV] || "").trim().toLowerCase();
  return value !== "false" && value !== "0";
};

/**
 * Auth, upload and `extends` definitions change collections that are set up
 * once at startup (auth strategies, upload routes, built-in collections):
 * they need a restart (LR1, LR3).
 */
export const NeedsRestart = (
  definition: CollectionConfigWithExtends,
): boolean =>
  Boolean(definition?.auth || definition?.upload || definition?.extends);

/** Slugs referenced by the relationship and upload fields of a field tree. */
export const ReferencedSlugs = (
  fields: Field[] | undefined,
  into = new Set<string>(),
): Set<string> => {
  for (const field of fields || []) {
    const anyField = field as any;
    if (
      (field.type === "relationship" || field.type === "upload") &&
      anyField.relationTo
    ) {
      const targets = Array.isArray(anyField.relationTo)
        ? anyField.relationTo
        : [anyField.relationTo];
      targets.forEach((slug: string) => into.add(slug));
    }
    if (Array.isArray(anyField.fields)) {
      ReferencedSlugs(anyField.fields, into);
    }
    if (Array.isArray(anyField.tabs)) {
      anyField.tabs.forEach((tab: any) => ReferencedSlugs(tab?.fields, into));
    }
    if (Array.isArray(anyField.blocks)) {
      anyField.blocks.forEach((block: any) =>
        ReferencedSlugs(block?.fields, into),
      );
    }
  }
  return into;
};

/** Slugs a definition references, in its own fields and in `extends.fields`. */
export const DefinitionReferences = (
  definition: CollectionConfigWithExtends,
): Set<string> => {
  const slugs = ReferencedSlugs(definition.fields);
  ReferencedSlugs(definition.extends?.fields as Field[], slugs);
  return slugs;
};

/**
 * Splits the custom entity definitions into those that go into the startup
 * config and those registered at runtime. The startup config gets the
 * definitions that need a restart and every plain definition they reference,
 * directly or through other plain definitions: a collection in the startup
 * config can't point to a collection that doesn't exist yet.
 */
export const SplitCustomEntities = <T extends CollectionConfigWithExtends>(
  definitions: T[],
): { startup: T[]; live: T[] } => {
  const valid = (definitions || []).filter((d) => d && d.slug);
  const bySlug = new Map(valid.map((d) => [d.slug, d]));
  const startupSlugs = new Set<string>();
  const queue = valid.filter(NeedsRestart);
  while (queue.length) {
    const definition = queue.shift();
    if (startupSlugs.has(definition.slug)) {
      continue;
    }
    startupSlugs.add(definition.slug);
    DefinitionReferences(definition).forEach((slug) => {
      const target = bySlug.get(slug);
      if (target && !startupSlugs.has(slug)) {
        queue.push(target);
      }
    });
  }
  // Definitions without a slug (extends) always go to the startup config.
  const startup = (definitions || []).filter(
    (d) => d && (!d.slug || startupSlugs.has(d.slug)),
  );
  const live = valid.filter((d) => !startupSlugs.has(d.slug));
  return { startup, live };
};

/**
 * Orders definitions so that each one comes after the definitions it
 * references. References inside a cycle can't all be satisfied: the
 * definitions of a cycle keep their input order (the sync registers them
 * without the missing relationships, then updates them).
 */
export const OrderByReferences = <T extends CollectionConfigWithExtends>(
  definitions: T[],
): T[] => {
  const bySlug = new Map(definitions.map((d) => [d.slug, d]));
  const ordered: T[] = [];
  const state = new Map<string, "visiting" | "done">();
  const visit = (definition: T) => {
    const current = state.get(definition.slug);
    if (current) {
      return;
    }
    state.set(definition.slug, "visiting");
    DefinitionReferences(definition).forEach((slug) => {
      const target = bySlug.get(slug);
      if (target && slug !== definition.slug) {
        visit(target);
      }
    });
    state.set(definition.slug, "done");
    ordered.push(definition);
  };
  definitions.forEach(visit);
  return ordered;
};

/**
 * Returns copies of the fields without the relationship and upload fields
 * that point to unknown collections (a polymorphic field keeps its known
 * targets), and the unknown slugs.
 */
export const DropUnknownRelationships = (
  fields: Field[] | undefined,
  known: Set<string>,
  missing = new Set<string>(),
): { fields: Field[]; missing: Set<string> } => {
  const result: Field[] = [];
  for (const field of fields || []) {
    const anyField = { ...(field as any) };
    if (
      (anyField.type === "relationship" || anyField.type === "upload") &&
      anyField.relationTo
    ) {
      const targets: string[] = Array.isArray(anyField.relationTo)
        ? anyField.relationTo
        : [anyField.relationTo];
      const knownTargets = targets.filter((slug) => known.has(slug));
      targets
        .filter((slug) => !known.has(slug))
        .forEach((slug) => missing.add(slug));
      if (!knownTargets.length) {
        continue;
      }
      if (Array.isArray(anyField.relationTo)) {
        anyField.relationTo = knownTargets;
      }
    }
    if (Array.isArray(anyField.fields)) {
      anyField.fields = DropUnknownRelationships(
        anyField.fields,
        known,
        missing,
      ).fields;
    }
    if (Array.isArray(anyField.tabs)) {
      anyField.tabs = anyField.tabs.map((tab: any) => ({
        ...tab,
        fields: DropUnknownRelationships(tab?.fields, known, missing).fields,
      }));
    }
    if (Array.isArray(anyField.blocks)) {
      anyField.blocks = anyField.blocks.map((block: any) => ({
        ...block,
        fields: DropUnknownRelationships(block?.fields, known, missing).fields,
      }));
    }
    result.push(anyField as Field);
  }
  return { fields: result, missing };
};

/**
 * How mzinga.config.ts prepares a collection, shared with the sync so that a
 * collection registered at runtime gets the same treatment as one in the
 * startup config.
 */
export type CustomEntityTransforms = {
  /** Definition → collection config (access, fields), before core sanitizes it. */
  transform: (
    config: any,
    definition: CollectionConfigWithExtends,
  ) => CollectionConfig;
  /** Changes that need the sanitized collection, as done after buildConfig. */
  attach: (collection: CollectionConfig) => void;
};

let transforms: CustomEntityTransforms | null = null;

/** Called by mzinga.config.ts when it builds the config. */
export const SetCustomEntityTransforms = (value: CustomEntityTransforms) => {
  transforms = value;
};

export const GetCustomEntityTransforms = (): CustomEntityTransforms | null =>
  transforms;
