import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { Prune } = require("../../../docker/prune-modules.js");

type Manifest = Record<string, unknown>;

describe("docker/prune-modules.js", () => {
  let root: string;
  const add = (where: string, manifest: Manifest, files: string[] = []) => {
    const dir = path.join(root, where);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify(manifest));
    files.forEach((file) => fs.writeFileSync(path.join(dir, file), ""));
  };
  const has = (where: string) => fs.existsSync(path.join(root, where));

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "prune-"));
  });
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  it("removes build tools and what only they use", () => {
    add("", {
      dependencies: { mzinga: "1", "@mzinga/bundler-webpack": "1", sass: "1" },
    });
    add("node_modules/mzinga", { dependencies: { sass: "1", shared: "1" } });
    add("node_modules/@mzinga/bundler-webpack", {
      dependencies: { webpack: "1", compression: "1" },
    });
    add("node_modules/webpack", {
      dependencies: { shared: "1", tapable: "1" },
    });
    ["sass", "tapable", "shared", "compression"].forEach((name) =>
      add(`node_modules/${name}`, {}),
    );
    expect(Prune(root)).toEqual({ kept: 4, removed: 3 });
    ["webpack", "tapable", "sass"].forEach((name) =>
      expect(has(`node_modules/${name}`)).toBe(false),
    );
    // Used by a build tool, but by Mzinga, too; and what serves the admin UI.
    expect(has("node_modules/shared")).toBe(true);
    expect(has("node_modules/compression")).toBe(true);
  });

  it("follows the version that Node.js finds, nested or not", () => {
    add("", { dependencies: { a: "1" } });
    add("node_modules/a", { dependencies: { b: "2" } });
    add("node_modules/b", { version: "1" });
    add("node_modules/a/node_modules/b", { version: "2" });
    Prune(root);
    expect(has("node_modules/a/node_modules/b")).toBe(true);
    expect(has("node_modules/b")).toBe(false);
  });

  it("keeps optional and peer packages that are installed", () => {
    add("", { dependencies: { a: "1" } });
    add("node_modules/a", {
      optionalDependencies: { native: "1", "other-system": "1" },
      peerDependencies: { peer: "1", "not-installed": "1" },
    });
    add("node_modules/native", {});
    add("node_modules/peer", {});
    expect(Prune(root)).toEqual({ kept: 3, removed: 0 });
  });

  it("keeps only the browser's files of the code editor", () => {
    add("", { dependencies: { "monaco-editor": "1" } });
    add("node_modules/monaco-editor", { dependencies: { dompurify: "1" } });
    add("node_modules/monaco-editor/min/vs", {}, ["loader.js"]);
    add("node_modules/monaco-editor/esm", {});
    add("node_modules/dompurify", {});
    Prune(root);
    expect(has("node_modules/monaco-editor/min/vs/loader.js")).toBe(true);
    expect(has("node_modules/monaco-editor/esm")).toBe(false);
    expect(has("node_modules/dompurify")).toBe(false);
  });

  it("stops when a dependency is missing", () => {
    add("", { dependencies: { a: "1" } });
    add("node_modules/a", { dependencies: { gone: "1" } });
    expect(() => Prune(root)).toThrow("Not installed: gone (for a)");
    expect(has("node_modules/a")).toBe(true);
  });

  it("removes types and source maps, not code or licences", () => {
    add("", { dependencies: { a: "1" } });
    add("node_modules/a", {}, [
      "index.js",
      "index.js.map",
      "index.d.ts",
      "README.md",
      "LICENSE.md",
      "readme.js",
    ]);
    Prune(root);
    expect(fs.readdirSync(path.join(root, "node_modules/a")).sort()).toEqual([
      "LICENSE.md",
      "index.js",
      "package.json",
      "readme.js",
    ]);
  });
});
