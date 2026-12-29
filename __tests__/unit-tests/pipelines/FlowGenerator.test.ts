import {
  CleanupFlow,
  FLOW_NAMESPACE,
  GenerateFlow,
} from "../../../src/pipelines/FlowGenerator";

const host = ["api.example.com"];
const credentials = new Map<string, any>(
  [
    { name: "crm", type: "basic", hosts: host, username: "svc" },
    {
      name: "bus",
      type: "amqp",
      host: "mq.example.com",
      port: 5671,
      username: "u",
    },
    {
      name: "stream",
      type: "kafka",
      bootstrapServers: ["k.example.com:9092"],
      securityProtocol: "PLAINTEXT",
    },
    {
      name: "mail",
      type: "smtp",
      host: "smtp.example.com",
      port: 587,
      transportStrategy: "SMTP_TLS",
      from: "a@example.com",
      storedSecrets: [],
    },
  ].map((c) => [c.name, c]),
);
const settings = { mzingaUrl: "http://mzinga-api:3000" };
const event = {
  type: "event",
  collectionSlug: "contacts",
  operations: ["create"],
};
const toHttp = (x = {}) => ({
  blockType: "http",
  url: "https://api.example.com/items",
  method: "POST",
  ...x,
});
const generate = (x: any = {}) =>
  GenerateFlow(
    {
      id: "abc",
      name: "Test",
      enabled: true,
      trigger: event,
      steps: [],
      publications: [toHttp()],
      ...x,
    } as any,
    credentials,
    settings,
  );
const all = (tasks: any[]): any[] =>
  tasks.flatMap((t) => [t, ...all(t.tasks || [])]);
const task = (flow: any, id: string) =>
  all(flow.tasks).find((t) => t.id === id);

describe("flow generator", () => {
  it.each([["\t"], ["\n"], ["\r"]])(
    "refuses an expression that a URL parser would put together: %j",
    (hidden) => {
      const url = `https://api.example.com/c?x={${hidden}{secret(inputs.event)}}`;
      const step = { ...toHttp({ url }), name: "a", responseFormat: "json" };
      const forEach = { blockType: "forEach", name: "e", steps: [step] };
      for (const pipeline of [
        { publications: [toHttp({ url })] },
        { steps: [step] },
        { steps: [forEach] },
      ]) {
        expect(() => generate(pipeline)).toThrow("line breaks in the URL");
      }
    },
  );

  it("evaluates nothing hidden with spaces, tabs or line breaks", () => {
    for (const hidden of ["\t", "\n", " ", "\u0000", "\u200b"]) {
      const bad = `{${hidden}{secret('X')}}`;
      const flow = generate({
        name: bad,
        trigger: { ...event, condition: `"${bad}" = "a"` },
        steps: [{ blockType: "jsonata", name: bad, expression: `"${bad}"` }],
        publications: [
          toHttp({
            headers: [{ name: "x-a", value: bad }],
            request: `{"body": "${bad}"}`,
          }),
          {
            blockType: "email",
            credential: "mail",
            to: ["a@example.com"],
            subject: bad,
          },
        ],
      });
      expect(JSON.stringify(flow)).not.toContain("{{secret('X')");
    }
  });

  it("limits the time of every transformation", () => {
    const flow = generate({
      steps: [
        {
          blockType: "forEach",
          name: "e",
          steps: [{ blockType: "jsonata", name: "a", expression: "$" }],
        },
      ],
    });
    const found = all(flow.tasks).filter((t) => t.type.includes("jsonata"));
    expect(found.length).toBeGreaterThan(5);
    expect(found.every((t) => t.timeout === "PT1M")).toBe(true);
  });

  it("says which pipeline writes, whatever started it", () => {
    for (const trigger of [
      event,
      { type: "schedule", schedule: "0 2 * * *" },
    ]) {
      const flow = generate({
        trigger,
        steps: [
          {
            blockType: "file",
            name: "s",
            task: "save",
            file: "file",
            collectionSlug: "files",
          },
        ],
        publications: [
          toHttp(),
          { blockType: "mzinga", collectionSlug: "copies" },
        ],
      });
      expect(task(flow, "step1_call").origin).toBe("pipeline/abc");
      expect(task(flow, "publish1_call").headers).toContain(
        '"x-mzinga-origin": "pipeline/abc"',
      );
      expect(task(flow, "publish2").origin).toBe("pipeline/abc");
    }
  });

  it("counts hops on requests, and cleans the event's label", () => {
    const { headers } = task(generate(), "publish1_call");
    expect(headers).toContain('"x-mzinga-hops": outputs.start.value.nextHops');
    expect(headers).toContain(
      '((labels.event ?? execution.id) | replace({"{": ""}))',
    );
  });

  it("starts event pipelines through an input, without a Kestra trigger", () => {
    const flow: any = generate();
    expect(flow).toMatchObject({
      id: "abc",
      namespace: FLOW_NAMESPACE,
      disabled: false,
      triggers: [],
      inputs: [
        {
          id: "event",
          type: "STRING",
          description: expect.stringContaining('"subject":"'),
        },
      ],
    });
  });

  it("disables the flow of a pipeline that isn't enabled", () => {
    expect(generate({ enabled: false }).disabled).toBe(true);
    expect(generate({ enabled: null }).disabled).toBe(true);
  });

  it.each([
    [
      { type: "schedule", schedule: "0 2 * * *" },
      { cron: "0 2 * * *", timezone: "UTC", recoverMissedSchedules: "NONE" },
    ],
    [{ type: "amqp", queue: "orders", credential: "bus" }, { queue: "orders" }],
    [
      { type: "kafka", topic: "orders", credential: "stream" },
      { topic: "orders", groupId: "mzinga-abc" },
    ],
  ])("makes the trigger of %j", (trigger, expected) => {
    const flow: any = generate({ trigger });
    expect(flow.triggers).toHaveLength(1);
    expect(flow.triggers[0]).toMatchObject(expected);
    // Kestra keeps messages back when a realtime trigger has a condition.
    expect(flow.triggers[0]).not.toHaveProperty("when");
    // A run by hand has no message: the user can enter one.
    expect(flow.inputs).toEqual(
      trigger.type === "schedule"
        ? undefined
        : [expect.objectContaining({ id: "message", required: false })],
    );
  });

  it("lets every target finish before the run fails", () => {
    const flow: any = generate({
      publications: [
        toHttp(),
        { blockType: "mzinga", collectionSlug: "copies" },
      ],
    });
    const block = task(flow, "publications");
    expect(block.tasks.map((t: any) => t.allowFailure)).toEqual([true, true]);
    const last = flow.tasks[flow.tasks.length - 1];
    expect(last).toMatchObject({
      id: "result",
      type: "io.kestra.plugin.core.execution.Fail",
    });
    expect(last.runIf).toContain("tasksWithState('FAILED')");
    // Fail ends the whole run, so no branch may have one.
    expect(all(block.tasks).some((t) => t.type.endsWith("Fail"))).toBe(false);
  });

  it("escapes what Kafka messages would have evaluated twice", () => {
    const flow = generate({
      publications: [{ blockType: "kafka", topic: "t", credential: "stream" }],
    });
    const { from } = task(flow, "publish1");
    for (const pair of ["{{", "{%", "{#"]) {
      expect(from.value).toContain(`'${pair}': '{\\u00`);
    }
    expect(task(flow, "publish1_message").expression).toContain("$refuse(");
  });

  it("writes to Mzinga with its own task and a key per event", () => {
    const flow = generate({
      publications: [{ blockType: "mzinga", collectionSlug: "copies" }],
    });
    expect(task(flow, "publish1")).toMatchObject({
      type: "io.mzinga.plugin.kestra.Upsert",
      url: settings.mzingaUrl,
      collection: "copies",
    });
    expect(task(flow, "publish1").idempotencyKey).toContain("abc:");
  });

  it("changes records by Mzinga ID, in a language", () => {
    const write = (x: object) =>
      task(
        generate({
          publications: [
            { blockType: "mzinga", collectionSlug: "stories", ...x },
          ],
        }),
        "publish1",
      );
    expect(
      write({ findBy: "id", language: "it", saveAs: "draft" }),
    ).toMatchObject({ byId: true, locale: "it", saveAs: "DRAFT" });
    expect(write({ findBy: "id" })).toMatchObject({
      byId: true,
      saveAs: "KEEP",
    });
    const before = write({ findBy: "externalId", language: null });
    for (const name of ["byId", "locale", "saveAs"]) {
      expect(before).not.toHaveProperty(name);
    }
    expect(write({ language: "en" })).toMatchObject({ locale: "en" });
  });

  it("has references to secrets, never the values", () => {
    const flow = JSON.stringify(
      generate({ publications: [toHttp({ credential: "crm" })] }),
    );
    expect(flow).toContain("secret('PASSWORD_CRM')");
  });

  it.each([
    [
      "a missing credential",
      { publications: [toHttp({ credential: "gone" })] },
    ],
    [
      "a server the credential isn't for",
      {
        publications: [
          toHttp({ credential: "crm", url: "https://evil.example.org/" }),
        ],
      },
    ],
    [
      "a Kestra expression",
      {
        steps: [
          { blockType: "jsonata", name: "x", expression: '"{{ secret(1) }}"' },
        ],
      },
    ],
  ])("refuses %s", (_, x) => {
    expect(() => generate(x)).toThrow();
  });

  it("passes data on as text, so that null and long numbers survive", () => {
    const flow: any = generate({
      steps: [{ blockType: "jsonata", name: "a", expression: "data.doc" }],
      publications: [{ blockType: "mzinga", collectionSlug: "copies" }],
    });
    expect(flow.inputs[0].type).toBe("STRING");
    expect(task(flow, "step1").from).toBe("{{ inputs.event }}");
    expect(task(flow, "step1").expression).toContain("$string(");
    expect(task(flow, "publish1").records).toBe("{{ outputs.step1.value }}");
  });

  describe("for each item", () => {
    const forEach = (x = {}) => ({
      blockType: "forEach",
      name: "each",
      items: "data.doc.lines",
      onItemError: "stop",
      steps: [
        { blockType: "jsonata", name: "a", expression: '{"n": $}' },
        {
          ...toHttp({ credential: "crm" }),
          name: "b",
          responseFormat: "json",
        },
      ],
      ...x,
    });

    it("runs its steps in a loop, with a key for each item", () => {
      const flow = generate({ steps: [forEach()] });
      const loop = task(flow, "step1_each");
      expect(loop).toMatchObject({
        type: "io.kestra.plugin.core.flow.Loop",
        concurrencyLimit: 8,
        transmitFailed: true,
      });
      expect(task({ tasks: loop.tasks }, "step1_1").from).toBe(
        "{{ fromJson(item.value).v }}",
      );
      const call = task({ tasks: loop.tasks }, "step1_2_call");
      expect(call.headers).toContain('~ ":step1_2" ~ ":" ~ item.index');
      expect(JSON.stringify(call)).toContain("PASSWORD_CRM");
      expect(loop.outputs[0].value).toContain("outputs.step1_2.value");
    });

    it("gives the next step its result", () => {
      const flow = generate({
        steps: [
          forEach(),
          { blockType: "jsonata", name: "x", expression: "results" },
        ],
      });
      expect(task(flow, "step2").from).toBe("{{ outputs.step1.value }}");
    });

    it("ends with a warning only when others go on", () => {
      expect(
        task(generate({ steps: [forEach()] }), "step1_warning"),
      ).toBeUndefined();
      const flow: any = generate({
        steps: [forEach({ onItemError: "continue" })],
      });
      expect(task(flow, "step1_each").transmitFailed).toBe(false);
      expect(flow.tasks.at(-1)).toMatchObject({
        id: "step1_warning",
        state: "WARNING",
      });
    });

    it("numbers the items: Kestra would run equal ones only once", () => {
      expect(
        task(generate({ steps: [forEach()] }), "step1_list").expression,
      ).toContain('(0).{ "i": $i, "v":');
    });

    it("limits the list, and the copies of the event", () => {
      const list = (x = {}) =>
        task(generate({ steps: [forEach()], ...x }), "step1_list").expression;
      expect(list()).toContain("> 1000 ?");
      expect(list()).toContain("(inputs.event) | length");
      expect(
        list({ trigger: { type: "schedule", schedule: "0 2 * * *" } }),
      ).not.toContain("too large");
    });

    it("checks the credentials and texts of its steps", () => {
      const withStep = (x: any) => () =>
        generate({ steps: [forEach({ steps: [x] })] });
      expect(
        withStep({ ...toHttp({ credential: "gone" }), name: "x" }),
      ).toThrow(/steps\.0\.steps\.0\.credential/);
      expect(
        withStep({ blockType: "jsonata", name: "x", expression: '"{{ x }}"' }),
      ).toThrow(/steps\.0\.steps\.0\.expression/);
    });
  });

  describe("all pages", () => {
    const pagesTask = (pages: any, step: any = {}, extra: any[] = []) => {
      const all = new Map([
        ...credentials,
        ...extra.map((c): any => [c.name, c]),
      ]);
      const flow: any = GenerateFlow(
        {
          id: "abc",
          name: "Test",
          enabled: true,
          trigger: event,
          steps: [
            toHttp({
              name: "Read",
              method: "GET",
              responseFormat: "json",
              pages,
              ...step,
            }),
          ],
          publications: [],
        } as any,
        all,
        settings,
      );
      return task(flow, "step1_call");
    };

    it("reads one answer without a type", () => {
      for (const pages of [
        undefined,
        null,
        {},
        { type: null, maxPages: 100 },
      ]) {
        expect(pagesTask(pages).type).toBe(
          "io.kestra.plugin.core.http.Request",
        );
      }
    });

    it("keeps settings of another type out", () => {
      const call = pagesTask({
        type: "link",
        items: "docs",
        next: "old",
        parameter: "page",
        parameterIn: "query",
        first: 3,
        more: "x",
      });
      expect(call).toMatchObject({
        type: "io.mzinga.plugin.kestra.RequestPages",
        method: "GET",
        next: "LINK_HEADER",
        items: "docs",
        maxPages: 100,
        servers: ["api.example.com:443"],
      });
      for (const name of [
        "nextField",
        "parameter",
        "parameterIn",
        "first",
        "moreField",
        "body",
        "retry",
      ]) {
        expect(call).not.toHaveProperty(name);
      }
    });

    it("passes the settings of a page number on, 0 included", () => {
      expect(
        pagesTask({
          type: "page",
          parameter: "p",
          parameterIn: "query",
          first: 0,
          more: "hasNextPage",
          last: "",
          maxPages: 5,
        }),
      ).toMatchObject({
        next: "PAGE_NUMBER",
        parameter: "p",
        parameterIn: "QUERY",
        first: 0,
        moreField: "hasNextPage",
        maxPages: 5,
      });
    });

    it("allows the credential's servers and signs in on every page", () => {
      const call = pagesTask(
        { type: "address", next: "@odata.nextLink" },
        { credential: "crm" },
      );
      expect(call.servers).toEqual(["api.example.com:443", "api.example.com"]);
      expect(call.options.auth).toMatchObject({ type: "BASIC" });

      const inQuery = pagesTask({ type: "link" }, { credential: "key" }, [
        {
          name: "key",
          type: "api-key",
          hosts: host,
          sendIn: "query",
          sendName: "k",
        },
      ]);
      expect(inQuery.secretQueryName).toBe("k");
      expect(inQuery.logLevel).toBe("INFO");
      expect(inQuery.secretQueryValue).toMatch(/^\{\{ secret\('.*'\) \}\}$/);
      expect(inQuery.uri).not.toContain("secret");
    });

    it("keeps addresses with a key out of the logs", () => {
      const key = {
        name: "key",
        type: "api-key",
        hosts: host,
        sendIn: "query",
        sendName: "k",
      };
      expect(pagesTask(null, { credential: "key" }, [key]).logLevel).toBe(
        "INFO",
      );
      expect(pagesTask(null, { credential: "crm" })).not.toHaveProperty(
        "logLevel",
      );
    });

    it("sends no idempotency key: each page is another request", () => {
      const step = { method: "POST", request: '{"body": {}}' };
      const pages = {
        type: "cursor",
        next: "c",
        parameter: "c",
        parameterIn: "body",
      };
      expect(pagesTask(pages, step).headers).not.toContain("idempotency-key");
      expect(pagesTask(null, step).headers).toContain("idempotency-key");
    });
  });

  describe("only when", () => {
    const step = (x = {}) => ({
      blockType: "jsonata",
      name: "a",
      expression: "1",
      condition: "data.doc.x = 1",
      ...x,
    });

    it("hands on what a step got when it doesn't run", () => {
      const flow = generate({ steps: [step()] });
      expect(task(flow, "step1_when").runIf).toContain("outputs.step1_if");
      expect(task(flow, "step1").format).toBe(
        "{{ outputs.step1_run.value ?? (inputs.event) }}",
      );
    });

    it("applies to targets, and to steps in a list", () => {
      const flow = generate({
        steps: [{ blockType: "forEach", name: "e", steps: [step()] }],
        publications: [toHttp({ condition: "x" }), toHttp()],
      });
      expect(task(flow, "step1_1_when")).toBeDefined();
      expect(task(flow, "publish1_when").tasks.at(-2).id).toBe("publish1_call");
      expect(task(flow, "publish2_when")).toBeUndefined();
    });

    it("keeps the warning of a list that may not run", () => {
      const flow: any = generate({
        steps: [
          {
            blockType: "forEach",
            name: "e",
            condition: "x",
            onItemError: "continue",
            steps: [step()],
          },
        ],
      });
      expect(flow.tasks.at(-1).runIf).toContain("outputs.step1_run_each.");
    });
  });

  it("sends other content types and HTML mail", () => {
    const flow = generate({
      publications: [
        toHttp({ contentType: "application/json-patch+json" }),
        {
          blockType: "email",
          to: ["a@example.com"],
          subject: "x",
          format: "html",
          credential: "mail",
        },
      ],
    });
    expect(task(flow, "publish1_call").contentType).toBe(
      "application/json-patch+json",
    );
    expect(task(flow, "publish2")).toHaveProperty("htmlTextContent");
    expect(task(flow, "publish2")).not.toHaveProperty("plainTextContent");
  });

  it("keeps to the limits of pace, also for a restored version", () => {
    const flow = generate({
      steps: [
        {
          blockType: "forEach",
          name: "e",
          atOnce: 99,
          pauseSeconds: 999,
          steps: [{ blockType: "jsonata", name: "a", expression: "1" }],
        },
      ],
    });
    expect(task(flow, "step1_each").concurrencyLimit).toBe(8);
    expect(task(flow, "step1_pause").pauseDuration).toBe("PT60S");
  });

  it("sends a key with API calls that change something", () => {
    const headers = (method: string) =>
      task(
        generate({
          steps: [{ ...toHttp({ method }), name: "x", responseFormat: "json" }],
        }),
        "step1_call",
      ).headers;
    expect(headers("POST")).toContain("idempotency-key");
    expect(headers("GET")).not.toContain("idempotency-key");
  });

  it("alerts by email only when asked", () => {
    expect(generate()).not.toHaveProperty("errors");
    const flow: any = generate({
      onError: { emails: ["ops@example.com"], credential: "mail" },
    });
    expect(flow.errors).toHaveLength(1);
  });

  it("removes old runs every night", () => {
    expect(JSON.stringify(CleanupFlow(7))).toContain("dateAdd(-7, 'DAYS')");
  });
});
