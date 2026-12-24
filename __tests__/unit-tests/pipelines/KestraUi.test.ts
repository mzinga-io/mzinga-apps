import { describe, expect, it } from "@jest/globals";
import { FLOW_NAMESPACE } from "../../../src/pipelines/FlowGenerator";
import { KestraUiAccess } from "../../../src/pipelines/ui/KestraUiAccess";
import {
  HideSecrets,
  PagePolicy,
  RewritePage,
} from "../../../src/pipelines/ui/KestraUiPage";
import {
  JoinAddress,
  JudgeKestraRequest,
  SplitAddress,
  WithoutEventLabel,
} from "../../../src/pipelines/ui/KestraUiRules";

const V = "/api/v1/main";
const judge = (method: string, address: string) => {
  const { path, query } = SplitAddress(address);
  return JudgeKestraRequest(method, path, query);
};

describe("requests to Kestra from its pages", () => {
  it.each([
    ["labels=event:E1&revision=2", "revision=2"],
    ["labels=event%3AE1", ""],
    ["labels%5B%5D=event:E1&labels=a:b", "labels=a%3Ab"],
    ["labels=a:b,event:E1", ""],
    ["labels=myevent:E1&wait=true", "labels=myevent%3AE1&wait=true"],
    // Kestra trims names, and ";" separates there.
    ["labels=event%20:E1", ""],
    ["labels=%09event:E1", ""],
    ["labels=EVENT:E1", ""],
    ["labels=a:{b}", ""],
    ["wait=true;labels=event:E1", "wait=true%3Blabels%3Devent%3AE1"],
    ["", ""],
  ])("a run by hand is a new one: %s", (query, passed) => {
    expect(WithoutEventLabel(new URLSearchParams(query)).toString()).toBe(
      passed,
    );
  });

  it.each([
    [`${V}/flows/mzinga.pipelines/abc`],
    [`${V}/flows/mzinga.pipelines/abc/graph`],
    [`${V}/triggers/mzinga.pipelines/abc`],
    [`${V}/metrics/names/mzinga.pipelines/abc`],
    [`${V}/executions/flows/mzinga.pipelines/abc`],
    [`${V}/executions/search?size=5&filters[flowId][EQUALS]=abc`],
    [`${V}/logs/search?filters[flowId][EQUALS]=abc`],
  ])("reads about one pipeline: %s", (address) => {
    expect(judge("GET", address)).toEqual({ kind: "pipeline", id: "abc" });
  });

  it.each([
    [`${V}/executions/run1`],
    [`${V}/executions/run1/follow`],
    [
      `${V}/executions/run1/file?path=kestra:///mzinga/pipelines/abc/executions/run1/tasks/a/b/c.txt`,
    ],
    [`${V}/logs/run1`],
    [`${V}/outputs/tasks/run1`],
    [`${V}/outputs/tasks/run1/task1`],
    [`${V}/metrics/run1`],
  ])("reads about one run: %s", (address) => {
    expect(judge("GET", address)).toEqual({ kind: "execution", id: "run1" });
  });

  it.each([
    ["file:///etc/passwd"],
    ["kestra:///mzinga/pipelines/abc/executions/run2/tasks/a.txt"],
    ["kestra:///x/executions/run1/../run2/a.txt"],
    ["nsfile:///a.txt"],
  ])("no other files: %s", (path) => {
    for (const name of ["file", "file/metas", "file/preview"]) {
      expect(judge("GET", `${V}/executions/run1/${name}?path=${path}`)).toEqual(
        { kind: "deny" },
      );
    }
    expect(judge("GET", `${V}/executions/run1/file`)).toEqual({ kind: "deny" });
  });

  it.each([["?"], [";filters[flowId][IN]="], [","], ["%2C"], ["#"]])(
    "a list never asks about a second pipeline: %s",
    (separator) => {
      const address = `${V}/executions/search?filters[flowId][IN]=mine${separator}other`;
      expect(judge("GET", address)).toEqual({ kind: "empty" });
    },
  );

  it("sends what was checked", () => {
    const { path, query } = SplitAddress("/a?b=1;c=2?d=3&e=%5B");
    expect(JoinAddress(path, query)).toBe("/a?b=1%3Bc%3D2%3Fd%3D3&e=%5B");
    expect(JoinAddress("/a", new URLSearchParams())).toBe("/a");
  });

  it("runs, repeats and stops, and names it for the audit log", () => {
    expect(judge("POST", `${V}/executions/mzinga.pipelines/abc`)).toEqual({
      kind: "pipeline",
      id: "abc",
      action: "run",
    });
    // Only checks the inputs.
    expect(
      judge("POST", `${V}/executions/mzinga.pipelines/abc/validate`),
    ).toEqual({ kind: "pipeline", id: "abc" });
    for (const [method, name, action] of [
      ["POST", "replay", "replay"],
      ["POST", "replay-with-inputs", "replay"],
      ["POST", "restart", "restart"],
      ["DELETE", "kill", "kill"],
    ]) {
      expect(judge(method, `${V}/executions/run1/actions/${name}`)).toEqual({
        kind: "execution",
        id: "run1",
        action,
      });
    }
  });

  it.each([
    ["PUT", `${V}/flows/mzinga.pipelines/abc`],
    ["DELETE", `${V}/flows/mzinga.pipelines/abc`],
    ["POST", `${V}/flows`],
    ["POST", `${V}/flows/mzinga.pipelines`],
    ["DELETE", `${V}/executions/run1`],
    // Shows the value of a secret.
    ["POST", `${V}/executions/run1/actions/eval`],
    ["POST", `${V}/executions/run1/actions/eval/task1`],
    ["POST", `${V}/expressions/render`],
    ["POST", `${V}/executions/run1/actions/change-status`],
    ["GET", `${V}/executions/run1/actions/kill`],
    ["GET", `${V}/flows/mzinga.system/cleanup`],
    ["POST", `${V}/executions/mzinga.system/cleanup`],
    ["GET", `${V}/flows/mzingaXpipelines/abc`],
    ["GET", `${V}/executions/webhook/mzinga.pipelines/abc/key`],
    ["GET", `${V}/secrets`],
    ["GET", `${V}/kv`],
    ["GET", `${V}/namespaces/mzinga.pipelines/files/export`],
    ["GET", `${V}/flows/mzinga.pipelines/abc/../../secrets`],
    ["GET", `${V}/flows/mzinga.pipelines/abc%2F..%2Fdef`],
    ["GET", `${V}/flows/mzinga.pipelines/abc;x=1`],
    ["GET", `//api/v1/main/flows/mzinga.pipelines/abc`],
    ["GET", "/health"],
  ])("refuses %s %s", (method, address) => {
    expect(judge(method, address)).toEqual({ kind: "deny" });
  });

  it.each([
    [`${V}/executions/search`],
    [`${V}/executions/search?filters[flowId][NOT_EQUALS]=abc`],
    [`${V}/executions/search?filters[flowId][EQUALS]=abc,def`],
    [
      `${V}/executions/search?filters[flowId][EQUALS]=abc&filters[flowId][EQUALS]=def`,
    ],
    [
      `${V}/executions/search?filters[flowId][EQUALS]=abc&filters%5BflowId%5D%5BIN%5D=def`,
    ],
    [`${V}/flows/search?filters[flowId][EQUALS]=abc`],
  ])("shows no list of more than one pipeline: %s", (address) => {
    expect(judge("GET", address)).toEqual({ kind: "empty" });
  });
});

describe("the page of Kestra", () => {
  const html = `<html><head><link href="/ui/loader.css"><script>window.KESTRA_UI_PATH = "/ui/";</script><script type="module" src="/ui/assets/a.js"></script></head></html>`;

  it("has the files under Mzinga's address", () => {
    const page = RewritePage(html);
    expect(page).toContain('href="/kestra/ui/loader.css"');
    expect(page).toContain('KESTRA_UI_PATH = "/kestra/ui/"');
    expect(page).not.toMatch(/"\/ui\//);
  });

  it("runs only the scripts it came with, and calls only Kestra", () => {
    const policy = PagePolicy("admin.example.com", RewritePage(html));
    const rule = (name: string) =>
      policy.split("; ").find((r) => r.startsWith(`${name} `));
    expect(rule("script-src")).toMatch(
      /^script-src admin\.example\.com\/kestra\/ui\/ 'sha256-[^']+'$/,
    );
    expect(rule("connect-src")).toBe("connect-src admin.example.com/kestra/");
    expect(rule("frame-ancestors")).toBe("frame-ancestors 'none'");
    expect(rule("sandbox")).not.toContain("allow-popups");
    expect(policy).not.toContain("unsafe-eval");
  });
});

describe("secrets in the data of a run", () => {
  const names = { parameters: ["k", "api.key"], headers: ["X-Auth-Token"] };

  it.each([
    ["https://a.example/x?k=S%2FK&b=1", "https://a.example/x?k=[hidden]&b=1"],
    [
      '{"uri":"https://a.example?b=1&api.key=abc"}',
      '{"uri":"https://a.example?b=1&api.key=[hidden]"}',
    ],
    ['{"x-auth-token":["abc","d"],"b":1}', '{"x-auth-token":"[hidden]","b":1}'],
    ['{"X-Auth-Token": "abc"}', '{"X-Auth-Token": "[hidden]"}'],
    [
      '"{\\"x-auth-token\\":\\"abc\\"}"',
      '"{\\"x-auth-token\\":\\"[hidden]\\"}"',
    ],
  ])("hides them in %s", (text, expected) => {
    expect(HideSecrets(text, names)).toBe(expected);
  });

  it("leaves everything else", () => {
    const text = '{"kk":"a","uri":"https://a.example?apixkey=1&ok=2","k":"v"}';
    expect(HideSecrets(text, names)).toBe(text);
    expect(HideSecrets(text, { parameters: [], headers: [] })).toBe(text);
  });
});

describe("who can open Kestra's pages", () => {
  it.each([
    [["admin"], true],
    [["pipelines-admin", "editor"], true],
    [["editor"], false],
    [["custom"], false],
    [undefined, false],
  ])("%j: %s", (roles, expected) => {
    expect(KestraUiAccess.CanOpen({ roles })).toBe(expected);
  });

  it("links to the flow of the pipeline", () => {
    expect(KestraUiAccess.PipelinePath("abc")).toBe(
      `/kestra/ui/main/flows/edit/${FLOW_NAMESPACE}/abc/executions`,
    );
  });
});
