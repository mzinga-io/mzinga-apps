import Pipelines from "../../../src/collections/Pipelines";
import { AUDIT_LOG_SLUG } from "../../../src/audit/AuditLog";
import { KestraClient } from "../../../src/pipelines/KestraClient";
import {
  PIPELINE_RUN_ENDPOINTS,
  RunsBackend,
} from "../../../src/pipelines/PipelineRunEndpoints";
import {
  DetailOf,
  RunStateOf,
  SummaryOf,
} from "../../../src/pipelines/PipelineRuns";
import { PipelineState } from "../../../src/pipelines/PipelineState";
import { AccessUtils } from "../../../src/utils/AccessUtils";

const at = (ms: number) =>
  new Date(Date.UTC(2026, 11, 27, 10, 0, 0, ms)).toISOString();
const state = (current: string, from = 0, to = 100) => ({
  current,
  startDate: at(from),
  ...(["SUCCESS", "FAILED", "SKIPPED", "WARNING", "KILLED"].includes(current)
    ? { endDate: at(to) }
    : {}),
});
const task = (taskId: string, current = "SUCCESS", from = 0, to = 100) => ({
  id: `t-${taskId}`,
  taskId,
  state: state(current, from, to),
});
const run = (x: any = {}): any => ({
  id: "run1",
  namespace: "mzinga.pipelines",
  flowId: "p1",
  flowRevision: 1,
  state: state("SUCCESS"),
  labels: [],
  taskRunList: [],
  ...x,
});
const pipeline: any = {
  id: "p1",
  enabled: true,
  trigger: { type: "event", collectionSlug: "contacts" },
  steps: [{ name: "Shape" }, { name: "Send" }, { name: "Last" }],
  publications: [{ blockType: "mzinga", collectionSlug: "copies" }],
};
const error = (taskId: string, message: string) => ({
  taskId,
  level: "ERROR",
  message,
  timestamp: at(1),
});

describe("how a run is shown", () => {
  it("knows Kestra's states, and takes a new one for a running one", () => {
    expect(
      [
        "QUEUED",
        "RETRYING",
        "SUCCESS",
        "WARNING",
        "FAILED",
        "KILLED",
        "NEW",
      ].map(RunStateOf),
    ).toEqual([
      "waiting",
      "running",
      "succeeded",
      "warning",
      "failed",
      "stopped",
      "running",
    ]);
  });

  it("says what started it", () => {
    const by = (x: any) => SummaryOf(run(x)).startedBy;
    const event = { key: "event", value: "e1" };
    expect(by({ labels: [event] })).toBe("event");
    expect(
      by({ labels: [event, { key: "system.replay", value: "true" }] }),
    ).toBe("repeat");
    expect(by({ trigger: { id: "schedule" } })).toBe("schedule");
    expect(by({ trigger: { id: "kafka" } })).toBe("message");
    expect(by({ labels: undefined })).toBe("hand");
  });

  it("has a duration only when it is over", () => {
    expect(SummaryOf(run()).durationMs).toBe(100);
    expect(SummaryOf(run({ state: state("RUNNING") }))).toMatchObject({
      durationMs: null,
      endedAt: null,
    });
  });

  it("puts the tasks of a step together", () => {
    const detail = DetailOf(
      run({
        state: state("FAILED"),
        taskRunList: [
          task("start"),
          task("step1"),
          task("step2_request", "SUCCESS", 100, 150),
          task("step2_call", "SUCCESS", 150, 300),
          task("step2_check", "FAILED", 300, 350),
        ],
      }),
      pipeline,
      [
        error("step2_check", "Failed to evaluate expression"),
        error("step2_check", "It answered HTTP 400"),
        error("step2_check", "It answered HTTP 400"),
        { taskId: "step2_check", level: "DEBUG", message: "stack" },
      ],
      [],
      false,
    );
    expect(
      detail.steps.map(({ key, name, kind, state: s, durationMs }) => [
        key,
        name,
        kind,
        s,
        durationMs,
      ]),
    ).toEqual([
      ["step1", "Shape", "step", "succeeded", 100],
      ["step2", "Send", "step", "failed", 250],
      ["step3", "Last", "step", "notReached", null],
      ["publish1", "copies", "target", "notReached", null],
    ]);
    expect(detail.steps[1].messages).toEqual([
      { level: "error", message: "It answered HTTP 400", at: at(1), times: 2 },
    ]);
    expect(detail.steps.map((s) => s.hasResult)).toEqual([
      true,
      false,
      false,
      false,
    ]);
  });

  it("keeps the general line when it is the only one", () => {
    const [step] = DetailOf(
      run({ state: state("FAILED"), taskRunList: [task("step1", "FAILED")] }),
      pipeline,
      [error("step1", "Failed to evaluate expression")],
      [],
      false,
    ).steps;
    expect(step.messages).toHaveLength(1);
  });

  it("tells skipped, warning, running, waiting and stopped apart", () => {
    const states = (kestra: string, tasks: any[]) =>
      DetailOf(
        run({ state: state(kestra), taskRunList: tasks }),
        { steps: pipeline.steps },
        [],
        [],
        false,
      ).steps.map((s) => s.state);
    expect(
      states("RUNNING", [
        task("step1_if"),
        task("step1_when", "SKIPPED"),
        task("step1"),
        task("step2_call", "RUNNING"),
      ]),
    ).toEqual(["skipped", "running", "waiting"]);
    expect(
      states("WARNING", [task("step1"), task("step1_warning", "WARNING")]),
    ).toEqual(["warning", "notReached", "notReached"]);
    // The call ended, then the run stopped.
    expect(states("KILLED", [task("step1"), task("step2_call")])).toEqual([
      "succeeded",
      "stopped",
      "notReached",
    ]);
  });

  it("shows why an item failed instead of that it failed", () => {
    const each = [error("step1_each", "Loop iteration 1 ended in FAILED in x")];
    const messages = (items: any[]) =>
      DetailOf(
        run({
          state: state("FAILED"),
          taskRunList: [task("step1_each", "FAILED")],
        }),
        pipeline,
        each,
        items,
        false,
      ).steps[0].messages.map((m) => m.message);
    expect(messages([])).toEqual(["Item 2 failed."]);
    expect(messages([error("step1_1", "Item 2: no function")])).toEqual([
      "Item 2: no function",
    ]);
  });

  it("names what isn't in the pipeline any more, and shows no steps when the condition wasn't met", () => {
    expect(
      DetailOf(
        run({ taskRunList: [task("step4")] }),
        pipeline,
        [],
        [],
        true,
      ).steps.at(-1).name,
    ).toBe("Step 4");
    expect(
      DetailOf(run({ taskRunList: [task("stop")] }), pipeline, [], [], false),
    ).toMatchObject({ conditionNotMet: true, steps: [] });
  });
});

describe("runs through the API", () => {
  const roles = jest.spyOn(AccessUtils, "GetPipelineRoles");
  const adminOnly = jest.spyOn(PipelineState.prototype, "AdminOnly");
  const calls: { method: string; url: string; body?: any }[] = [];
  let answers: Record<string, any>;
  let audits: any[];
  let stored: any;
  const owner = { id: "u1", roles: ["maker"], collection: "users" };
  const admin = { id: "u9", roles: ["admin"], collection: "users" };

  beforeEach(() => {
    calls.length = 0;
    audits = [];
    stored = { ...pipeline, owner: "u1" };
    roles.mockReturnValue(["admin", "pipelines-admin", "maker"]);
    adminOnly.mockResolvedValue(new Set());
    answers = {
      "GET /executions/run1": run(),
      "GET /logs/run1": [],
      "GET /flows/mzinga.pipelines/p1": { revision: 1 },
      "POST /executions/mzinga.pipelines/p1": { id: "new1" },
      "POST /executions/run1/actions/replay": { id: "new2" },
      "DELETE /executions/run1/actions/kill": {},
    };
    const fetchFn = (async (address: string, init: any = {}) => {
      const url = new URL(address);
      const path = url.pathname.replace("/api/v1/main", "");
      const method = init.method || "GET";
      calls.push({ method, url: path + url.search, body: init.body });
      const answer = answers[`${method} ${path}`];
      return answer === undefined
        ? new Response("{}", { status: 404 })
        : new Response(JSON.stringify(answer));
    }) as any;
    RunsBackend.Kestra = () => new KestraClient("http://k", "u", "p", fetchFn);
  });

  const ask = async (
    method: string,
    path: string,
    user: any,
    params: any = {},
    more: any = {},
  ) => {
    const { handler } = PIPELINE_RUN_ENDPOINTS.find(
      (e) => e.path === path && e.method === method,
    ) as any;
    const answer: any = { status: 200 };
    const res: any = {
      set: () => res,
      type: () => res,
      status: (s: number) => {
        answer.status = s;
        return res;
      },
      json: (b: any) => {
        answer.body = b;
        return res;
      },
      send: (b: string) => {
        answer.body = JSON.parse(b);
        return res;
      },
    };
    const payload: any = {
      collections: {
        pipelines: { config: Pipelines },
        [AUDIT_LOG_SLUG]: {},
      },
      find: async ({ collection, where }: any) => {
        if (collection !== "pipelines") {
          return { docs: [{ tokenIn: "header", tokenPath: "x-token" }] };
        }
        const mustOwn = where.and[1]?.owner?.equals;
        return {
          docs: !mustOwn || mustOwn === stored.owner ? [stored] : [],
        };
      },
      create: async ({ data }: any) => {
        audits.push(data);
        return data;
      },
      db: { connection: { db: { collection: () => ({}) } } },
    };
    await handler(
      {
        user,
        payload,
        params: { id: "p1", run: "run1", ...params },
        query: {},
        body: {},
        ...more,
      },
      res,
    );
    return answer;
  };

  it("shows them to the owner and to admins, not to others", async () => {
    answers["GET /executions/search"] = { results: [run()], total: 21 };
    const status = async (user: any) =>
      (await ask("get", "/:id/runs", user)).status;
    expect(await status(null)).toBe(401);
    expect(await status(owner)).toBe(200);
    expect(await status(admin)).toBe(200);
    expect(await status({ id: "u2", roles: ["pipelines-admin"] })).toBe(200);
    expect(await status({ id: "u2", roles: ["maker"] })).toBe(404);
    expect(await status({ id: "u1", roles: ["editor"] })).toBe(404);
  });

  it("asks for the runs of this pipeline only, in the states wanted", async () => {
    answers["GET /executions/search"] = { results: [run()], total: 21 };
    const { body } = await ask(
      "get",
      "/:id/runs",
      owner,
      {},
      {
        query: { state: "stopped", page: "2" },
      },
    );
    expect(body).toMatchObject({ totalDocs: 21, totalPages: 3, page: 2 });
    const query = new URL(`http://k${calls[0].url}`).searchParams;
    expect(query.get("filters[flowId][EQUALS]")).toBe("p1");
    expect(query.get("filters[state][IN]")).toBe("KILLED,CANCELLED");
    expect(
      (
        await ask(
          "get",
          "/:id/runs",
          owner,
          {},
          { query: { state: "toString" } },
        )
      ).status,
    ).toBe(400);
  });

  it("keeps runs with data of administration collections for admins, also after a change", async () => {
    adminOnly.mockResolvedValue(new Set(["p1"]));
    expect((await ask("get", "/:id/runs/:run", owner)).status).toBe(403);
    expect((await ask("get", "/:id/runs/:run", admin)).status).toBe(200);
    adminOnly.mockResolvedValue(new Set());
    stored.trigger = { type: "event", collectionSlug: "users" };
    expect((await ask("get", "/:id/runs/:run", owner)).status).toBe(403);
  });

  it("refuses runs of other pipelines and odd IDs", async () => {
    answers["GET /executions/run1"] = run({ flowId: "p2" });
    expect((await ask("get", "/:id/runs/:run", owner)).status).toBe(404);
    calls.length = 0;
    expect(
      (await ask("get", "/:id/runs/:run", owner, { run: "../flows" })).status,
    ).toBe(404);
    expect(calls).toEqual([]);
  });

  it("gives a step's result, without secrets, and nothing else of the run", async () => {
    answers["GET /executions/run1"] = run({
      taskRunList: [task("step1"), task("step2_call")],
      inputs: { event: '{"id":"e1"}' },
    });
    answers["GET /outputs/tasks/run1/t-step1"] = {
      value: '{"response":{"headers":{"X-Token":["abc"]}}}',
    };
    const data = (step: string) =>
      ask("get", "/:id/runs/:run/data/:step", owner, { step });
    expect((await data("start")).body).toEqual({ data: { id: "e1" } });
    expect((await data("step1")).body).toEqual({
      data: { response: { headers: { "X-Token": "[hidden]" } } },
    });
    expect((await data("step2_call")).status).toBe(404);
    expect((await data("step2")).status).toBe(404);
    answers["GET /outputs/tasks/run1/t-step1"] = { value: "x".repeat(1e6) };
    expect((await data("step1")).status).toBe(413);
  });

  it("starts a run by hand, and records it", async () => {
    const event = { data: { operation: "create", doc: { id: "1" } } };
    const { status, body } = await ask(
      "post",
      "/:id/runs",
      owner,
      {},
      {
        body: { data: event },
      },
    );
    expect([status, body]).toEqual([201, { id: "new1" }]);
    expect(calls.at(-1).body.get("event")).toBe(JSON.stringify(event));
    expect(audits.at(-1)).toMatchObject({
      action: "pipeline.run",
      documentId: "p1",
      outcome: "success",
    });
    stored.enabled = false;
    expect((await ask("post", "/:id/runs", owner)).status).toBe(409);
  });

  it("doesn't start on an incomplete event: the run would send empty records", async () => {
    const start = (body: any) => ask("post", "/:id/runs", owner, {}, { body });
    const doc = { id: "1", title: "One" };
    for (const data of [
      undefined,
      null,
      "x",
      [doc],
      {},
      { doc },
      { data: null },
      { data: [doc] },
      { data: {} },
      { data: doc },
      { data: { operation: "create", doc: "1" } },
      { data: { operation: "create", doc: {} } },
    ]) {
      const { status, body } = await start({ data });
      expect([status, body.errors[0].path]).toEqual([400, "data"]);
      expect(body.errors[0].message).toMatch(/whole event/);
    }
    expect(calls).toEqual([]);
    expect(audits).toEqual([]);
    // Only events have this form.
    stored.trigger = { type: "amqp" };
    expect((await start({ data: { doc } })).status).toBe(201);
    stored.trigger = { type: "schedule" };
    expect((await start({})).status).toBe(201);
  });

  describe("again", () => {
    const again = async (x: any, revision = 1) => {
      answers["GET /executions/run1"] = run(x);
      answers["GET /flows/mzinga.pipelines/p1"] = { revision };
      calls.length = 0;
      const { status } = await ask("post", "/:id/runs/:run/repeat", owner);
      return [status, calls.at(-1).url];
    };
    const event = {
      labels: [{ key: "event", value: "e1" }],
      inputs: { event: "{}" },
    };
    const replay = "/executions/run1/actions/replay?revision=";
    const start = "/executions/mzinga.pipelines/p1";

    it("retries a failed event as the same event", async () => {
      expect(await again({ ...event, state: state("FAILED") })).toEqual([
        201,
        `${replay}1`,
      ]);
    });
    it("is a new event when it succeeded or the pipeline changed", async () => {
      expect(await again(event)).toEqual([201, start]);
      expect(await again({ ...event, state: state("FAILED") }, 2)).toEqual([
        201,
        start,
      ]);
    });
    it("keeps what a schedule, queue or topic gave", async () => {
      expect(await again({ trigger: { id: "amqp" } }, 3)).toEqual([
        201,
        `${replay}3`,
      ]);
    });
    it("waits for the end", async () => {
      expect((await again({ state: state("RUNNING") }))[0]).toBe(409);
    });
  });

  it("stops only what still runs", async () => {
    expect((await ask("post", "/:id/runs/:run/stop", owner)).status).toBe(409);
    answers["GET /executions/run1"] = run({ state: state("RUNNING") });
    expect((await ask("post", "/:id/runs/:run/stop", owner)).status).toBe(202);
    expect(audits.at(-1)).toMatchObject({ action: "pipeline.kill" });
  });

  it("doesn't tell addresses when Kestra is away", async () => {
    RunsBackend.Kestra = () =>
      new KestraClient("http://k", "u", "p", async () => {
        throw new Error("connect ECONNREFUSED 10.0.0.1:8080");
      });
    const { status, body } = await ask("get", "/:id/runs/:run", owner);
    expect(status).toBe(502);
    expect(JSON.stringify(body)).not.toContain("10.0.0.1");
    RunsBackend.Kestra = () => null;
    expect((await ask("get", "/:id/runs", owner)).status).toBe(503);
  });
});
