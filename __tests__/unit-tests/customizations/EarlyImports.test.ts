import { describe, expect, it, jest } from "@jest/globals";

// server.ts and the scripts load these before Mzinga reads its config. Until
// then, Node can't load the styles that the backoffice's components import.
jest.mock("mzinga/dist/collections/config/sanitize", () => {
  throw new Error("loaded too early: it imports backoffice components");
});
jest.mock("../../../src/utils/ConfigUtils", () => {
  throw new Error("loaded too early: it imports backoffice components");
});

describe("modules loaded before the config", () => {
  it.each([
    "customizations/ImportCustomEntityFiles",
    "customizations/CustomEntities",
  ])("%s doesn't load the backoffice", (path) => {
    expect(() => jest.requireActual(`../../../src/${path}`)).not.toThrow();
  });
});
