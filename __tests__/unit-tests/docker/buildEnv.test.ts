import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";

const SCRIPT = path.resolve(
  __dirname,
  "../../../docker-entrypoint/build-env.js",
);
const PAGE = fs.readFileSync(
  path.resolve(__dirname, "../../../src/index.html"),
  "utf8",
);

describe("docker-entrypoint/build-env.js", () => {
  let root: string;
  const page = () => path.join(root, "build/index.html");
  const run = (env: Record<string, string>) =>
    spawnSync(process.execPath, [SCRIPT, path.join(root, "dist")], {
      env,
      encoding: "utf8",
    });
  const settings = () => {
    const scripts = fs
      .readFileSync(page(), "utf8")
      .match(/<script id="mzinga-env">([\s\S]*?)<\/script>/g);
    expect(scripts).toHaveLength(1);
    const window: { _env_?: Record<string, string> } = {};
    vm.runInNewContext(scripts[0].replace(/<\/?script[^>]*>/g, ""), { window });
    return { ...window._env_ };
  };

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "build-env-"));
    fs.mkdirSync(path.join(root, "dist"));
    fs.mkdirSync(path.join(root, "build"));
    fs.writeFileSync(page(), PAGE);
  });
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  it("puts the public settings in the admin page, and no others", () => {
    expect(
      run({ TENANT: "t", MZINGA_PUBLIC_A: "1", SECRET_VALUE: "x" }).status,
    ).toBe(0);
    expect(settings()).toEqual({
      TENANT: "t",
      PAYLOAD_PUBLIC_A: "1",
    });
    expect(fs.readFileSync(page(), "utf8")).not.toContain("env-config.js");
    expect(
      fs.readFileSync(path.join(root, "dist/env-config.js"), "utf8"),
    ).toContain('"TENANT":"t"');
  });

  it("replaces the settings when the container starts again", () => {
    run({ TENANT: "t", KESTRA_ENABLED: "false" });
    run({ TENANT: "t", KESTRA_ENABLED: "true" });
    expect(settings().KESTRA_ENABLED).toBe("true");
  });

  it("keeps values that look like HTML or replacement patterns", () => {
    const value = "</script><script>x()</script> $& $1 $`";
    run({ MZINGA_PUBLIC_A: value });
    expect(settings().PAYLOAD_PUBLIC_A).toBe(value);
  });

  it("works without an admin page", () => {
    fs.rmSync(page());
    expect(run({ TENANT: "t" }).status).toBe(0);
  });
});
