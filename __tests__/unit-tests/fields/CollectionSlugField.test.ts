import { describe, expect, it } from "@jest/globals";
import {
  CollectionSlugField,
  ValidateCollectionSlug,
} from "../../../src/fields/CollectionSlugField";
import {
  AsAmdModule,
  MONACO_LANGUAGE_FILE,
} from "../../../src/utils/MonacoLanguageFiles";

describe("CollectionSlugField", () => {
  it("is stored as text, so the database accepts collections created later", () => {
    const field = CollectionSlugField({ exclude: ["users"] }) as any;
    expect(field.name).toBe("collectionSlug");
    expect(field.type).toBe("text");
    expect(field.options).toBeUndefined();
    expect(field.custom).toEqual({ exclude: ["users"] });
  });

  it("accepts any collection registered now, custom entities created at runtime included", () => {
    const payload = { collections: { stories: {}, betasample: {} } };
    expect(ValidateCollectionSlug()("betasample", { payload })).toBe(true);
    expect(ValidateCollectionSlug()("missing", { payload })).toBe(
      '"missing" is not a collection.',
    );
  });

  it("rejects excluded collections and empty values", () => {
    const payload = { collections: { users: {} } };
    expect(ValidateCollectionSlug(["users"])("users", { payload })).toBe(
      '"users" can\'t be chosen here.',
    );
    expect(ValidateCollectionSlug()("", { payload })).toBe(
      "This field is required.",
    );
  });

  it("leaves the existence check to the server in the browser", () => {
    expect(ValidateCollectionSlug()("anything", {})).toBe(true);
  });
});

describe("Monaco language files", () => {
  it("matches only the translation files", () => {
    expect(MONACO_LANGUAGE_FILE.exec("/min/vs/nls/lang/it.js")?.[1]).toBe("it");
    expect(MONACO_LANGUAGE_FILE.exec("/min/vs/nls/lang/zh-cn.js")?.[1]).toBe(
      "zh-cn",
    );
    expect(MONACO_LANGUAGE_FILE.test("/min/vs/nls/lang/../../loader.js")).toBe(
      false,
    );
    expect(MONACO_LANGUAGE_FILE.test("/min/vs/loader.js")).toBe(false);
  });

  it("appends an AMD module so the loader's callback runs", () => {
    const source = 'globalThis._VSCODE_NLS_LANGUAGE="it";';
    expect(AsAmdModule(source)).toBe(
      `${source}\n;define([], function () { return {}; });\n`,
    );
  });
});
