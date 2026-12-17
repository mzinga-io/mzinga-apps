import fs from "fs";
import path from "path";
import { LoadResult } from "../types";
import { FSUtils } from "../utils/FSUtils";
import { MZingaLogger } from "../utils/MZingaLogger";
import {
  CustomEntitiesStore,
  MongoCustomEntitiesStore,
} from "./CustomEntitiesStore";
import { ToCollectionConfig } from "./DefinitionConfig";

export { ToCollectionConfig, transformToSafeAccess } from "./DefinitionConfig";

const traverseDataObject = (inputData) => {
  const result = [];
  const keys = Object.keys(inputData);

  keys.forEach((key) => {
    const value = inputData[key];
    if (typeof value === "string") {
      result.push({
        name: key,
        type: "text",
      });
      return;
    }
    if (typeof value === "number") {
      result.push({
        name: key,
        type: "number",
      });
      return;
    }
    if (typeof value === "boolean") {
      result.push({
        name: key,
        type: "checkbox",
      });
      return;
    }

    // if it's an array
    if (
      typeof value === "object" &&
      value.toString() !== "[object Object]" &&
      Object.prototype.hasOwnProperty.call(value, "length")
    ) {
      if (!value.length) {
        return;
      }
      result.push({
        name: key,
        type: "array",
        fields: traverseDataObject(value[0]),
      });
      return;
    }
    if (typeof value === "object") {
      result.push({
        name: key,
        type: "group",
        fields: traverseDataObject(value),
      });
      return;
    }
  });
  return result;
};

export type FileDefinitionSource = "definitions" | "drops" | "payloads";

/** A definition read from the tenant folders, where 1.x kept them. */
export type FileDefinition = {
  slug: string;
  definition: Record<string, any>;
  source: FileDefinitionSource;
};

export type Definition = { slug: string; definition: Record<string, any> };

/**
 * Custom entity definitions: the published documents of the `customEntities`
 * collection (Phase 4), plus definition files of 1.x tenants that haven't been
 * moved into the collection yet (ImportCustomEntityFiles does that at startup).
 */
export class CustomEntities {
  private readonly fsUtils: FSUtils;
  constructor(
    private readonly tenant?: string,
    private readonly store: CustomEntitiesStore = new MongoCustomEntitiesStore(),
  ) {
    if (!this.tenant) {
      this.tenant = process.env.TENANT;
    }
    this.fsUtils = new FSUtils(this.tenant);
  }

  get Store(): CustomEntitiesStore {
    return this.store;
  }

  private async loadFolder(
    source: FileDefinitionSource,
  ): Promise<FileDefinition[]> {
    const baseDir = this.fsUtils.GetBaseDirByType(source);
    if (!baseDir.result) {
      return [];
    }
    const files = fs
      .readdirSync(baseDir.strData)
      .filter((f) => f.endsWith(".json") || f.endsWith(".js"));
    const loaded = await Promise.all(
      files.map(async (f): Promise<FileDefinition | null> => {
        try {
          let data = await import(path.join(baseDir.strData, f));
          if (data.default) {
            data = data.default;
          }
          const slug = data.slug || path.parse(f).name;
          // `payloads` holds sample documents: the fields are inferred from them.
          const definition =
            source === "payloads" && !data.fields
              ? { slug, fields: traverseDataObject(data) }
              : { ...data, slug };
          return { slug, definition, source };
        } catch (e) {
          MZingaLogger.Instance?.error(
            `[CUSTOM-ENTITIES] Could not read ${source}/${f}: ${(e as Error)?.message}`,
          );
          return null;
        }
      }),
    );
    return loaded.filter(Boolean);
  }

  /** Files in `definitions`, `drops` (saved, not yet moved) and `payloads`; later folders win. */
  async LoadFileDefinitions(): Promise<FileDefinition[]> {
    const bySlug = new Map<string, FileDefinition>();
    for (const source of ["payloads", "definitions", "drops"] as const) {
      for (const file of await this.loadFolder(source)) {
        bySlug.set(file.slug, file);
      }
    }
    return Array.from(bySlug.values());
  }

  /** Published definitions, then the files that were never imported. */
  async LoadDefinitions(): Promise<Definition[]> {
    const stored = await this.store.LoadDefinitions();
    const state = await this.store.LoadFileImportState();
    const known = new Set([
      ...stored.map((d) => d.slug),
      ...(state?.importedSlugs || []),
    ]);
    const files = (await this.LoadFileDefinitions()).filter(
      (f) => !known.has(f.slug),
    );
    return [...stored, ...files.map(({ slug, definition }) => ({ slug, definition }))];
  }

  /** Configs as served by `GET /configs/custom-collections`. Throws when the database can't be read. */
  async GetAll(): Promise<LoadResult[]> {
    const definitions = await this.LoadDefinitions();
    return [
      {
        result: true,
        data: definitions.map(({ slug, definition }) =>
          ToCollectionConfig(definition, slug),
        ),
      },
    ];
  }
}
