/**
 * Used while the images are built: takes out of node_modules what a running
 * server never loads, the tools that build the admin UI above all.
 *
 *   node docker/prune-modules.js <folder with package-lock.json and node_modules>
 *
 * It follows the dependencies from package.json, as Node.js finds them, and
 * stops at the packages of BUILD_ONLY. What it didn't reach is deleted. So a
 * package that something else needs stays, even when a build tool uses it, too.
 */
const fs = require("fs");
const path = require("path");

/** Dependencies that only the build, the command line or the browser uses. */
const BUILD_ONLY = {
  // This application
  "": [
    "@typescript/native",
    "assert",
    "buffer",
    "copyfiles",
    "cross-env",
    "node-polyfill-webpack-plugin",
    "sass",
    "stream-browserify",
    "tty-browserify",
    "typescript",
    "util",
  ],
  // `mzinga build` and `mzinga generate:types`; the admin UI is already built
  mzinga: [
    "@swc-node/register",
    "@swc/core",
    "html-webpack-plugin",
    "json-schema-to-typescript",
    "sass",
    "swc-loader",
    "terser-webpack-plugin",
    "ts-essentials",
    "typescript",
  ],
  // Everything except what serves the built files (dist/scripts/serve.js)
  "@mzinga/bundler-webpack": (name) =>
    !["compression", "connect-history-api-fallback"].includes(name),
};

/**
 * Packages whose files the server hands to browsers, without running them: only
 * these files stay, and not what the package depends on.
 */
const FOR_BROWSERS = {
  "monaco-editor": ["LICENSE", "ThirdPartyNotices.txt", "min", "package.json"],
};

const isBuildOnly = (owner, name) => {
  const rule = BUILD_ONLY[owner];
  return typeof rule === "function" ? rule(name) : !!rule?.includes(name);
};

const FILES =
  /(\.d\.[cm]?ts|\.map|\.tsbuildinfo)$|^(readme|changelog|history)(\.(md|markdown|txt))?$/i;

const read = (dir) =>
  JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"));

/** The folder that Node.js would use for `name` from inside `from`. */
const find = (root, from, name) => {
  for (let dir = from; ; dir = path.dirname(dir)) {
    const candidate = path.join(dir, "node_modules", name);
    if (fs.existsSync(path.join(candidate, "package.json"))) {
      return candidate;
    }
    if (dir === root) {
      return null;
    }
  }
};

const Reachable = (root) => {
  const reached = new Set();
  const missing = [];
  const queue = [[root, ""]];
  while (queue.length) {
    const [dir, owner] = queue.pop();
    const manifest = read(dir);
    const names = Object.keys({
      ...manifest.dependencies,
      ...manifest.optionalDependencies,
      ...manifest.peerDependencies,
    });
    for (const name of names) {
      // Types have no code. TypeScript is a peer of packages that only check with it.
      if (
        name.startsWith("@types/") ||
        name === "typescript" ||
        isBuildOnly(owner, name)
      ) {
        continue;
      }
      const found = find(root, dir, name);
      if (!found) {
        // npm decides about peers; only a dependency has to be there.
        if (name in (manifest.dependencies || {})) {
          missing.push(`${name} (for ${owner || "the application"})`);
        }
      } else if (!reached.has(found)) {
        reached.add(found);
        if (!FOR_BROWSERS[name]) {
          queue.push([found, name]);
        }
      }
    }
  }
  return { reached, missing };
};

/** Every installed package, the nested ones too. */
const Installed = (modules, found = []) => {
  if (!fs.existsSync(modules)) {
    return found;
  }
  for (const entry of fs.readdirSync(modules)) {
    const dir = path.join(modules, entry);
    if (entry.startsWith("@")) {
      for (const scoped of fs.readdirSync(dir)) {
        found.push(path.join(dir, scoped));
        Installed(path.join(dir, scoped, "node_modules"), found);
      }
    } else if (!entry.startsWith(".")) {
      found.push(dir);
      Installed(path.join(dir, "node_modules"), found);
    }
  }
  return found;
};

const removeFiles = (dir) => {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      removeFiles(full);
    } else if (entry.isFile() && FILES.test(entry.name)) {
      fs.rmSync(full);
    }
  }
};

const Prune = (root) => {
  const modules = path.join(root, "node_modules");
  const { reached, missing } = Reachable(root);
  if (missing.length) {
    throw new Error(`Not installed: ${missing.join(", ")}`);
  }
  const removed = Installed(modules).filter((dir) => !reached.has(dir));
  // The deepest first: a kept package can be inside the folder of a removed one.
  for (const dir of removed.reverse()) {
    const nested = path.join(dir, "node_modules");
    if (Installed(nested).some((inner) => reached.has(inner))) {
      throw new Error(`${dir} isn't used, but a package inside it is`);
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }
  fs.rmSync(path.join(modules, ".bin"), { recursive: true, force: true });
  for (const [name, files] of Object.entries(FOR_BROWSERS)) {
    const dir = path.join(modules, name);
    for (const entry of fs.existsSync(dir) ? fs.readdirSync(dir) : []) {
      if (!files.includes(entry)) {
        fs.rmSync(path.join(dir, entry), { recursive: true });
      }
    }
  }
  removeFiles(modules);
  return { kept: reached.size, removed: removed.length };
};

module.exports = { Prune, Reachable };

if (require.main === module) {
  const { kept, removed } = Prune(path.resolve(process.argv[2] || "."));
  console.log(`node_modules: ${kept} packages kept, ${removed} removed`);
}
