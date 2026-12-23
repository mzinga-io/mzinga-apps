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
          type: "JSON",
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
