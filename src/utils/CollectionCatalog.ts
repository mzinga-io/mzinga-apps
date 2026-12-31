/** Where a collection comes from. */
export type CollectionKind = "built-in" | "custom-entity" | "plugin";

/**
 * Remembers which collections are built into mzinga-apps and which come from
 * custom entity definitions, as decided when the config is built
 * and updated when custom entities are registered at runtime. Everything
 * else in the running config was added by a plugin (forms, form submissions,
 * ...). Filled by `mzinga.config.ts`.
 */
class Catalog {
  private builtIn = new Set<string>();
  private customEntities = new Set<string>();
  private extended = new Map<string, unknown[]>();

  SetBuiltIn(slugs: string[]): void {
    this.builtIn = new Set(slugs.filter(Boolean));
  }

  SetCustomEntities(slugs: string[]): void {
    this.customEntities = new Set(slugs.filter(Boolean));
  }

  /** A custom entity registered at runtime (live registration). */
  AddCustomEntity(slug: string): void {
    if (slug) {
      this.customEntities.add(slug);
    }
  }

  RemoveCustomEntity(slug: string): void {
    this.customEntities.delete(slug);
  }

  /** The fields of a collection before the first extension adds or hides some. */
  RememberFields(slug: string, fields: unknown[] | undefined): void {
    if (!this.extended.has(slug)) {
      this.extended.set(slug, [...(fields || [])]);
    }
  }

  /** Undefined when no extension changed the collection. */
  FieldsBeforeExtensions(slug: string): unknown[] | undefined {
    return this.extended.get(slug);
  }

  IsBuiltIn(slug: string): boolean {
    return this.builtIn.has(slug);
  }

  IsCustomEntity(slug: string): boolean {
    return this.customEntities.has(slug);
  }

  KindOf(slug: string): CollectionKind {
    if (this.builtIn.has(slug)) {
      return "built-in";
    }
    if (this.customEntities.has(slug)) {
      return "custom-entity";
    }
    return "plugin";
  }
}

export const CollectionCatalog = new Catalog();
