import jsonata from "jsonata";
import Pipelines from "../../../src/collections/Pipelines";
import { KestraClient } from "../../../src/pipelines/KestraClient";
import { FindKestraExpressions } from "../../../src/pipelines/PipelineModel";
import { PIPELINE_PREVIEW_ENDPOINT } from "../../../src/pipelines/PipelinePreview";
import { RunsBackend } from "../../../src/pipelines/PipelineRunEndpoints";
import {
  SampleEvent,
  WhereIsSample,
} from "../../../src/pipelines/PreviewSample";
import { JSONATA_HELP } from "../../../src/pipelines/help/JsonataHelp";
import { JsonataHelpHtml } from "../../../src/pipelines/help/JsonataHelpPage";
import { AccessUtils } from "../../../src/utils/AccessUtils";

describe("help page for JSONata", () => {
  const samples = JSONATA_HELP.flatMap((section) => section.samples);

  it.each(samples.map((sample) => [sample.text, sample] as const))(
    "%s",
    async (_text, { input, expression, result }) => {
      const found = await jsonata(expression).evaluate(input);
      // Lists of JSONata carry marks of their own.
      expect(
        found === undefined ? undefined : JSON.parse(JSON.stringify(found)),
      ).toEqual(result);
      expect(FindKestraExpressions(expression)).toEqual([]);
    },
  );

  it("shows every sample, as text", () => {
    const html = JsonataHelpHtml();
    expect(html.match(/<h3>/g)).toHaveLength(samples.length);
    expect(html).toContain("&quot;Order &quot; &amp; number");
    expect(html).not.toMatch(/<script|undefined/);
    // Marks for code are gone, except in expressions.
    expect(html.replace(/<pre[\s\S]*?<\/pre>/g, "")).not.toContain("`");
    const ids = Array.from(html.matchAll(/href="#([^"]+)"/g), ([, id]) => id);
    ids.forEach((id) => expect(html).toContain(`id="${id}"`));
  });
});

describe("sample for an expression", () => {
  it("is what the step before gave", () => {
    const from = (path: string) => WhereIsSample(path, 3);
    expect(from("trigger.condition").source).toBe("start");
    expect(from("steps.0.expression").source).toBe("start");
    expect(from("steps.2.condition").source).toBe("step2");
    expect(from("steps.2.steps.1.expression")).toEqual({
      source: "step2",
      isItem: true,
    });
    expect(from("publications.0.request").source).toBe("step3");
    expect(WhereIsSample("publications.0.request", 0).source).toBe("start");
  });

  it("starts with what the trigger gives", () => {
    expect(SampleEvent("start", "event", "contacts")).toContain("contacts/1");
    expect(SampleEvent("start", "schedule")).toContain("scheduledAt");
    expect(SampleEvent("step1", "event", "contacts")).toBe("{}");
  });
});

describe("preview of a transformation", () => {
  const roles = jest.spyOn(AccessUtils, "GetPipelineRoles");
  const calls: { method: string; url: string; body?: any }[] = [];
  let answers: Record<string, any>;

  beforeEach(() => {
    calls.length = 0;
    roles.mockReturnValue(["admin", "pipelines-admin", "maker"]);
    answers = {
      "POST /executions/mzinga.system/preview": {
        id: "r1",
        state: { current: "SUCCESS" },
        taskRunList: [{ id: "t1", taskId: "result" }],
      },
      "GET /outputs/tasks/r1/t1": { value: '{"v":[1,null]}' },
      "DELETE /executions/r1": {},
    };
    const fetchFn = (async (address: string, init: any = {}) => {
      const path = new URL(address).pathname.replace("/api/v1/main", "");
      const method = init.method || "GET";
      calls.push({ method, url: address, body: init.body });
      const answer = answers[`${method} ${path}`];
      return answer === undefined
        ? new Response("{}", { status: 404 })
        : new Response(JSON.stringify(answer));
    }) as any;
    RunsBackend.Kestra = () => new KestraClient("http://k", "u", "p", fetchFn);
  });

  const ask = async (body: any, user: any = { id: "u", roles: ["maker"] }) => {
    const answer: any = { status: 200 };
    const res: any = {
      set: () => res,
      status: (s: number) => {
        answer.status = s;
        return res;
      },
      json: (b: any) => {
        answer.body = b;
        return res;
      },
    };
    await (PIPELINE_PREVIEW_ENDPOINT as any).handler(
      {
        user,
        body,
        payload: { collections: { pipelines: { config: Pipelines } } },
      },
      res,
    );
    return answer;
  };

  it("gives the result and removes the run", async () => {
    const { body } = await ask({ expression: "a", data: { a: [1, null] } });
    expect(body).toEqual({ ok: true, result: [1, null], isEmpty: false });
    expect(calls[0].body.get("data")).toBe('{"a":[1,null]}');
    expect(calls.at(-1)).toMatchObject({ method: "DELETE" });
  });

  it("tells null and nothing apart", async () => {
    answers["GET /outputs/tasks/r1/t1"] = { value: '{"v":null}' };
    expect((await ask({ expression: "a" })).body.isEmpty).toBe(false);
    answers["GET /outputs/tasks/r1/t1"] = { value: "{}" };
    expect((await ask({ expression: "a" })).body.isEmpty).toBe(true);
  });

  it("says why it failed, and removes that run too", async () => {
    answers["POST /executions/mzinga.system/preview"].state.current = "FAILED";
    answers["GET /logs/r1"] = [
      {
        taskId: "result",
        level: "ERROR",
        message: "Failed to evaluate expression",
      },
      { taskId: "result", level: "ERROR", message: "No such function" },
    ];
    expect((await ask({ expression: "$x()" })).body).toEqual({
      ok: false,
      message: "No such function",
    });
    expect(calls.at(-1)).toMatchObject({ method: "DELETE" });
  });

  it("is only for who defines pipelines, and only for JSONata", async () => {
    expect((await ask({ expression: "a" }, null)).status).toBe(401);
    expect(
      (await ask({ expression: "a" }, { id: "u", roles: ["editor"] })).status,
    ).toBe(403);
    expect((await ask({ expression: "a +" })).status).toBe(400);
    expect((await ask({ expression: '"{{ secret(1) }}"' })).status).toBe(400);
    expect((await ask({ expression: "a", data: "x".repeat(1e6) })).status).toBe(
      413,
    );
    expect(calls).toEqual([]);
  });

  it("asks for patience while Kestra doesn't have the flow", async () => {
    delete answers["POST /executions/mzinga.system/preview"];
    const { status, body } = await ask({ expression: "a" });
    expect([status, body.errors[0].message]).toEqual([
      503,
      "Kestra isn't ready for it yet: try again in a minute.",
    ]);
  });
});
