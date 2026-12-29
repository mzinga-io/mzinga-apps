import { readFileSync } from "fs";
import path from "path";

/**
 * Packages that share a React context (or a class) between Mzinga core and
 * these apps. With two copies in the admin bundle, our components look for the
 * context in the wrong one: "The `useSlate` hook must be used inside the
 * <Slate> component's context". When core moves to another version, so must
 * package.json here.
 */
const SHARED = [
  "react",
  "react-dom",
  "react-router",
  "slate",
  "slate-dom",
  "slate-history",
  "slate-react",
  "mzinga",
];

describe("dependencies shared with Mzinga core", () => {
  const { packages } = JSON.parse(
    readFileSync(path.resolve(__dirname, "../../../package-lock.json"), "utf8"),
  );
  it.each(SHARED)("has one copy of %s", (name) => {
    const copies = Object.keys(packages).filter(
      (key) => key.split("node_modules/").pop() === name && key !== "",
    );
    expect(copies).toEqual([`node_modules/${name}`]);
  });
});
