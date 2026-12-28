import { describe, expect, it } from "@jest/globals";
import jsonata from "jsonata";
import {
  ConnectorRequest,
  CONNECTORS,
  FindConnectorProblems,
} from "../../../src/pipelines/connectors";
import { CredentialUses } from "../../../src/pipelines/CredentialModel";
import { GenerateFlow } from "../../../src/pipelines/FlowGenerator";
import {
  FindKestraExpressions,
  FindUnknownBlocks,
  ValidatePublications,
} from "../../../src/pipelines/PipelineModel";

const step = (
  system: string,
  operation: string,
  values: Record<string, unknown> = {},
  more: Record<string, unknown> = {},
): any => ({
  blockType: "connector",
  name: "x",
  system,
  operation,
  url: "https://api.example.com",
  values,
  ...more,
});

const plain = (value: unknown) => JSON.parse(JSON.stringify(value));
const send = async (call: any, input: unknown = {}) =>
  plain(
    await jsonata(ConnectorRequest(call).request as string).evaluate(input),
  );

const every = Object.entries(CONNECTORS).flatMap(([system, { operations }]) =>
  Object.entries(operations).map(
    ([name, operation]) => [system, name, operation] as const,
  ),
);
const sample = (field: any) =>
  field.kind === "object"
    ? { jsonata: '{ "a": 1 }' }
    : field.kind === "choice"
      ? field.options[0]
      : field.kind === "list"
        ? "1, 2"
        : "7";

describe("work tools (K34)", () => {
  it.each(every)(
    "%s %s: valid with all fields and with only the required ones",
    async (system, name, operation) => {
      const all = Object.fromEntries(
        operation.fields.map((f) => [f.name, sample(f)]),
      );
      const required = Object.fromEntries(
        operation.fields
          .filter((f) => f.required)
          .map((f) => [f.name, sample(f)]),
      );
      for (const values of [all, required]) {
        const call = step(system, name, values);
        expect(FindConnectorProblems({ steps: [call] })).toEqual([]);
        expect(FindKestraExpressions(ConnectorRequest(call))).toEqual([]);
        const request = await send(call);
        if (request.path !== undefined) {
          expect(request.path).toMatch(/^\/[^\s#]*$/);
        }
        expect(JSON.stringify(request)).not.toContain("$f_");
      }
      // Without a required field the pipeline can't be saved.
      for (const field of operation.fields.filter((f) => f.required)) {
        const rest = { ...required, [field.name]: "" };
        expect(
          FindConnectorProblems({ steps: [step(system, name, rest)] }),
        ).toHaveLength(1);
      }
      // Field names are unique, and pages need GET or POST.
      const names = operation.fields.map((f) => f.name);
      expect(new Set(names).size).toBe(names.length);
      if (operation.pages) {
        expect(["GET", "POST"]).toContain(operation.method);
      }
    },
  );

  it("creates a Jira issue from texts and JSONata", async () => {
    expect(
      await send(
        step("jira", "createIssue", {
          project: "ABC",
          type: "Task",
          summary: { jsonata: "data.doc.title" },
          labels: { jsonata: "data.doc.tags" },
          fields: { jsonata: '{ "priority": { "name": "High" } }' },
        }),
        { data: { doc: { title: 'A "title"', tags: "one" } } },
      ),
    ).toEqual({
      path: "/rest/api/2/issue",
      body: {
        fields: {
          project: { key: "ABC" },
          issuetype: { name: "Task" },
          summary: 'A "title"',
          labels: ["one"],
          priority: { name: "High" },
        },
      },
    });
  });

  it("reads from the whole input, also when that is a list", async () => {
    const request = await send(
      step("jira", "addComment", {
        issue: "ABC-1",
        text: { jsonata: '$join($.name, ", ")' },
      }),
      [{ name: "a" }, { name: "b" }],
    );
    expect(request.body).toEqual({ body: "a, b" });
  });

  it("changes an Azure DevOps work item with a patch, one field too", async () => {
    const call = step("azureDevOps", "updateWorkItem", {
      item: { jsonata: "id" },
      state: "Closed",
    });
    expect(ConnectorRequest(call).contentType).toBe(
      "application/json-patch+json",
    );
    expect(await send(call, { id: 12 })).toEqual({
      path: "/_apis/wit/workItems/12",
      query: { "api-version": "7.1" },
      body: [{ op: "add", path: "/fields/System.State", value: "Closed" }],
    });
    const create = step("azureDevOps", "createWorkItem", {
      type: "User Story",
      title: "T",
      fields: { jsonata: '{ "System.Tags": "a; b", "System.AreaPath": "X" }' },
    });
    const request = await send(create);
    expect(request.path).toBe("/_apis/wit/workitems/$User%20Story");
    expect(request.body.map((c: any) => c.path)).toEqual([
      "/fields/System.Title",
      "/fields/System.Tags",
      "/fields/System.AreaPath",
    ]);
  });

  it("reads at most 200 work items, given as numbers or texts", async () => {
    const read = (ids: unknown) =>
      send(step("azureDevOps", "readWorkItems", { ids: { jsonata: "ids" } }), {
        ids,
      });
    expect((await read([1, "2"])).body.ids).toEqual([1, 2]);
    expect((await read([5])).body.ids).toEqual([5]);
    await expect(
      read(Array.from({ length: 201 }, (_, i) => i)),
    ).rejects.toMatchObject({
      message: expect.stringContaining("at most 200"),
    });
  });

  it("keeps data inside its part of the address", async () => {
    const get = (issue: unknown) =>
      send(
        step("gitlab", "getIssue", {
          project: "group/app",
          issue: { jsonata: "issue" },
        }),
        { issue },
      );
    expect((await get("1/notes?x=1")).path).toBe(
      "/api/v4/projects/group%2Fapp/issues/1%2Fnotes%3Fx%3D1",
    );
    await expect(get("..")).rejects.toMatchObject({
      message: expect.stringContaining("Not possible in an address"),
    });
    await expect(get(undefined)).rejects.toMatchObject({
      message: expect.stringContaining("Issue is empty"),
    });
    await expect(get("")).rejects.toMatchObject({
      message: expect.stringContaining("Issue is empty"),
    });
  });

  it("leaves out what is empty", async () => {
    const request = await send(
      step("github", "listIssues", {
        owner: "o",
        repository: "r",
        state: "",
        labels: { jsonata: "nothing" },
      }),
    );
    expect(request).toEqual({
      path: "/repos/o/r/issues",
      query: { per_page: 100 },
    });
  });

  it.each([
    [{ system: "constructor" }, "steps.0.system"],
    [{ operation: "toString" }, "steps.0.operation"],
    [{ values: { issue: "A-1", other: "x" } }, "steps.0.values"],
    [{ values: { issue: { jsonata: "(" } } }, "steps.0.values"],
    [{ values: { issue: 5 } }, "steps.0.values"],
    [{ values: ["A-1"] }, "steps.0.values"],
    [{ url: null }, "steps.0.url"],
  ])("refuses %j", (change, field) => {
    const call = { ...step("jira", "getIssue", { issue: "A-1" }), ...change };
    const problems = FindConnectorProblems({ steps: [call] });
    expect(problems.map((p) => p.field)).toEqual([field]);
    // In a "for each" too, and when an old version is restored.
    expect(
      FindConnectorProblems({
        steps: [{ blockType: "forEach", steps: [call] }],
      }),
    ).toHaveLength(1);
    expect(() => flow({ steps: [call] })).toThrow(field);
  });

  it("creates or changes a record by its key, whatever the key holds", async () => {
    const values = {
      key: "code",
      value: { jsonata: "id" },
      fields: { jsonata: '{ "name": name }' },
    };
    const input = { id: "O'Neil/1", name: "x" };
    expect(
      await send(
        step("salesforce", "upsertRecord", { object: "Account", ...values }),
        input,
      ),
    ).toEqual({
      path: "/services/data/v66.0/sobjects/Account/code/O'Neil%2F1",
      body: { name: "x" },
    });
    expect(
      await send(
        step("dynamics", "upsertRow", { table: "accounts", ...values }),
        input,
      ),
    ).toEqual({
      path: "/api/data/v9.2/accounts(code='O''Neil%2F1')",
      body: { name: "x" },
    });
  });

  it("never creates a Dynamics row when it should change one", () => {
    const headers = (operation: string) =>
      ConnectorRequest(
        step("dynamics", operation, { table: "t", row: "1", key: "k" }),
      ).headers;
    const match = { name: "If-Match", value: "*" };
    expect(headers("updateRow")).toContainEqual(match);
    expect(headers("upsertRow")).not.toContainEqual(match);
    expect(headers("upsertRow")).toContainEqual({
      name: "OData-Version",
      value: "4.0",
    });
  });

  it.each([
    ["customer", { comments: "x" }, true],
    ["team", { work_notes: "x" }, false],
  ])("shows a comment to the %s only", async (kind, body, isPublic) => {
    const note = { text: "x", kind: { jsonata: "kind" } };
    const now = step("serviceNow", "addComment", {
      table: "incident",
      record: "1",
      ...note,
    });
    const jira = step("jiraService", "addComment", { request: "A-1", ...note });
    expect((await send(now, { kind })).body).toEqual(body);
    expect((await send(jira, { kind })).body).toEqual({
      body: "x",
      public: isPublic,
    });
    // An internal text must not become public by mistake.
    for (const call of [now, jira]) {
      await expect(send(call, { kind: "Team" })).rejects.toMatchObject({
        message: expect.stringContaining("customer or team"),
      });
    }
  });

  it.each([
    [undefined, "ORDERBYsys_id"],
    ["active=true", "active=true^ORDERBYsys_id"],
    ["active=true^ORDERBYDESCnumber", "active=true^ORDERBYDESCnumber"],
  ])("reads ServiceNow pages in a fixed order: %s", async (query, sent) => {
    const request = await send(
      step("serviceNow", "findRecords", { table: "incident", query }),
    );
    expect(request.query.sysparm_query).toBe(sent);
  });

  it("sends HubSpot filters as one group, one filter too", async () => {
    const find = async (filters?: unknown) =>
      (
        await send(
          step("hubspot", "findRecords", {
            type: "companies",
            ...(filters ? { filters } : {}),
          }),
        )
      ).body;
    expect(
      await find({ jsonata: '{ "propertyName": "a", "operator": "EQ" }' }),
    ).toEqual({
      filterGroups: [{ filters: [{ propertyName: "a", operator: "EQ" }] }],
      limit: 200,
    });
    expect(await find()).toEqual({ limit: 200 });
  });

  it("asks to keep the secret of a Teams workflow in a credential", () => {
    const problems = FindConnectorProblems({
      publications: [
        step(
          "teamsSend",
          "sendMessage",
          { text: "x" },
          { url: "https://flow.example.com/invoke?sp=1&sig=abc" },
        ),
      ],
    });
    expect(problems[0].message).toContain("api-key");
  });
});

const credentials = new Map<string, any>([
  ["tool", { name: "tool", type: "bearer", hosts: ["slack.com"] }],
]);
const flow = (pipeline: any) =>
  GenerateFlow(
    {
      id: "a1",
      name: "P",
      enabled: true,
      trigger: { type: "schedule", schedule: "0 2 * * *" },
      ...pipeline,
    },
    credentials,
    { mzingaUrl: "http://mzinga.example.com" } as any,
  );

describe("work tools in a flow", () => {
  const message = step(
    "slack",
    "sendMessage",
    { channel: "C1", text: "x" },
    { url: null, credential: "tool" },
  );

  it("may use a credential only for the server of the tool", () => {
    expect(CredentialUses({ steps: [message] })[0]).toMatchObject({
      kind: "http",
      url: "https://slack.com/api",
    });
    expect(() =>
      flow({ steps: [{ ...message, url: "https://other.example.com" }] }),
    ).toThrow("may not be sent to this server");
  });

  it.each(["steps", "publications"])(
    "fail when Slack answers 200 with an error, in %s",
    async (place) => {
      const { tasks } = flow({ [place]: [message] });
      const id = place === "steps" ? "step1" : "publish1";
      const check: any = tasks.find((t) => t.id === `${id}_answer`);
      const run = (body: unknown) =>
        jsonata(check.expression).evaluate({ body });
      await expect(
        run({ ok: false, error: "not_in_channel" }),
      ).rejects.toMatchObject({
        message: expect.stringContaining(
          "Slack refused the request: not_in_channel",
        ),
      });
      expect(await run({ ok: true })).toBe(true);
    },
  );

  it("read all pages with the paging of the tool", () => {
    const { tasks } = flow({
      steps: [
        step("jira", "findIssues", { jql: "project = ABC" }),
        { ...message, operation: "listMessages", values: { channel: "C1" } },
      ],
    });
    expect(tasks.find((t) => t.id === "step1_call")).toMatchObject({
      next: "CURSOR",
      items: "issues",
      parameter: "nextPageToken",
      parameterIn: "BODY",
      lastField: "isLast",
    });
    expect(tasks.find((t) => t.id === "step2_call")).toMatchObject({
      items: "messages",
      nextField: "response_metadata.next_cursor",
    });
  });

  it("go on after an answer without content, such as 204", () => {
    const { tasks } = flow({ steps: [message] });
    const from = (id: string) => (tasks.find((t) => t.id === id) as any).from;
    expect(from("step1")).toContain("(outputs.step1_call.body ?? '') is empty");
    expect(from("step1_check")).toContain("outputs.step1_call.body ?? ''");
  });

  it("count as something that a pipeline does", () => {
    expect(ValidatePublications([], [message])).toBe(true);
    expect(FindUnknownBlocks({ steps: [message] })).toEqual([]);
  });
});
