/** Where a collection comes from. */
export type CollectionKind = "built-in" | "custom-entity" | "plugin";

/**
 * Remembers which collections are built into mzinga-apps and which come from
 * custom entity definitions, as decided when the config is built. Everything
 * else in the running config was added by a plugin (forms, form submissions,
 * ...). Filled once by `mzinga.config.ts`.
 */
class Catalog {
  private builtIn = new Set<string>();
  private customEntities = new Set<string>();

  SetBuiltIn(slugs: string[]): void {
    this.builtIn = new Set(slugs.filter(Boolean));
  }

  SetCustomEntities(slugs: string[]): void {
    this.customEntities = new Set(slugs.filter(Boolean));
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
