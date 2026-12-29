import PipelineCredentials from "../../../src/collections/PipelineCredentials";
import Pipelines from "../../../src/collections/Pipelines";
import { HELP_TITLES } from "../../../src/help/HelpPaths";
import { AddHelpTools } from "../../../src/mcp/HelpTools";
import { HideUrls, HideUrlsInText } from "../../../src/mcp/HiddenUrls";
import { CreateBackofficeServer } from "../../../src/mcp/McpServers";
import { AddPipelineTools } from "../../../src/mcp/PipelineTools";
import { CREDENTIAL_TYPES } from "../../../src/pipelines/CredentialModel";
import { RunsBackend } from "../../../src/pipelines/PipelineRunEndpoints";

const SECRET = "TOPSECRET";
let stores: Record<string, any[]>;
let writes: any[];
let clock = 0;
const stamp = () => new Date(1_800_000_000_000 + ++clock * 1000).toISOString();

const matches = (doc: any, where: any): boolean =>
  Object.entries(where || {}).every(([field, test]: any) =>
    field === "and"
      ? test.every((w: any) => matches(doc, w))
      : field === "or"
        ? test.some((w: any) => matches(doc, w))
        : test.in
          ? test.in.includes(doc[field])
          : field.includes(".credential")
            ? JSON.stringify(doc).includes(`"credential":"${test.equals}"`)
            : doc[field] === test.equals,
  );

const stories = { slug: "stories", fields: [{ name: "title", type: "text" }] };
const payload = {
  secret: "test-only",
  config: {
    serverURL: "https://bo.example.com",
    routes: { admin: "/admin" },
    collections: [],
    localization: false,
  },
  collections: {
    stories: { config: stories },
    pipelines: { config: Pipelines },
    "pipeline-credentials": { config: PipelineCredentials },
  },
  find: async ({ collection, where }: any) => {
    const docs = (stores[collection] || []).filter((d) => matches(d, where));
    return { docs, totalDocs: docs.length };
  },
  create: async (args: any) => {
    writes.push(args);
    const missing = args.data.secretLater ? ["password"] : [];
    const doc = {
      id: `n${writes.length}`,
      ...args.data,
      missingSecrets: missing,
      updatedAt: stamp(),
    };
    (stores[args.collection] = stores[args.collection] || []).push(doc);
    return doc;
  },
  update: async (args: any) => {
    writes.push(args);
    const doc = stores[args.collection].find((d) => d.id === args.id);
    return Object.assign(doc, args.data, { updatedAt: stamp() });
  },
  delete: async (args: any) => writes.push(args),
} as any;

const toolsFor = (level: any, roles = ["pipelines-admin"], on = payload) => {
  const tools: Record<string, any> = {};
  const req: any = {
    payload: on,
    user: { id: "c1", collection: "api-clients", name: "Assistant", roles },
    t: (key: string) => key,
    context: {},
  };
  const caller = { id: "c1", name: "Assistant", roles, level };
  CreateBackofficeServer(
    async () => ({}) as any,
    caller,
    (server) => {
      const register = server.registerTool.bind(server) as any;
      (server as any).registerTool = (name: string, config: any, cb: any) => {
        tools[name] = { config, cb };
        return register(name, config, cb);
      };
      AddHelpTools(server, req);
      AddPipelineTools(server, req, caller);
    },
  );
  const call = async (name: string, input = {}) => {
    const { isError, content } = await tools[name].cb(input);
    return isError ? { refused: content[0].text } : JSON.parse(content[0].text);
  };
  const change = async (kind: string, input: any) => {
    const preview = await call(`preview_${kind}_change`, input);
    if (!preview.previewCode) {
      return { preview };
    }
    const { previewCode } = preview;
    const applied = await call(`apply_${kind}_change`, {
      ...input,
      previewCode,
    });
    return { preview, applied };
  };
  return { tools, call, change };
};

const credential = (settings = {}) => ({
  action: "save",
  id: "crm",
  value: {
    type: "basic",
    settings: { hosts: ["api.example.com"], username: "svc", ...settings },
  },
});
const definition = (url = "https://api.example.com/items") => ({
  name: "Stories to CRM",
  trigger: {
    type: "event",
    collectionSlug: "stories",
    operations: ["create"],
  },
  publications: [{ blockType: "http", url, method: "POST", credential: "crm" }],
});
const saved = {
  id: "c9",
  name: "crm",
  type: "basic",
  hosts: ["api.example.com"],
  username: "svc",
  storedSecrets: ["password"],
  missingSecrets: [] as string[],
};

beforeEach(() => {
  stores = {};
  writes = [];
});

describe("Pipeline tools", () => {
  it("are there for who sees every pipeline, where pipelines are on", () => {
    const names = (...args: Parameters<typeof toolsFor>) =>
      Object.keys(toolsFor(...args).tools).filter((n) => n !== "read_help");
    expect(names("administration", ["editor"])).toEqual([]);
    expect(names("administration", ["integrator"])).toEqual([]);
    expect(
      names("administration", ["admin"], { ...payload, collections: {} }),
    ).toEqual([]);
    const read = toolsFor("read").tools;
    expect(
      Object.values(read).every((t) => t.config.annotations.readOnlyHint),
    ).toBe(true);
    expect(names("read")).not.toContain("control_pipeline_run");
    expect(names("administration")).toEqual(
      expect.arrayContaining([
        "apply_pipeline_change",
        "apply_pipeline_credential_change",
        "control_pipeline_run",
      ]),
    );
  });

  it("save a credential without its secret, and say who enters it where", async () => {
    const { change } = toolsFor("administration");
    const { preview, applied } = await change(
      "pipeline_credential",
      credential(),
    );
    expect(preview.after.secrets).toEqual({
      entered: [],
      missing: ["password"],
    });
    expect(applied.nextStep).toContain(
      "https://bo.example.com/admin/collections/pipeline-credentials/n1",
    );
    expect(writes).toHaveLength(1);
    expect(writes[0]).toMatchObject({
      overrideAccess: false,
      data: { name: "crm", secretLater: true },
    });
  });

  it.each([
    ["basic", { password: SECRET }],
    ["basic", { token: SECRET }],
    ["headers", { secretHeaders: [{ name: "X-Key", value: SECRET }] }],
    ["oauth2", { tokenUrl: `https://a.example.com/token?key=${SECRET}` }],
  ])(
    "refuse a secret in a credential (%s), without repeating it",
    async (type, settings) => {
      const { call } = toolsFor("administration");
      const { refused } = await call("preview_pipeline_credential_change", {
        action: "save",
        id: "crm",
        value: { type, settings },
      });
      expect(refused).toMatch(/backoffice/);
      expect(refused).not.toContain(SECRET);
    },
  );

  it("don't send a saved secret somewhere else", async () => {
    stores["pipeline-credentials"] = [{ ...saved }];
    const { call } = toolsFor("administration");
    const { refused } = await call(
      "preview_pipeline_credential_change",
      credential({ hosts: ["evil.example.org"] }),
    );
    expect(refused).toMatch(/entered again/);
    expect(refused).toContain("/pipeline-credentials/c9");
  });

  it("save a new pipeline disabled, once", async () => {
    stores["pipeline-credentials"] = [
      { ...saved, storedSecrets: [], missingSecrets: ["password"] },
    ];
    const { call, change } = toolsFor("administration");
    const input = { action: "save", value: definition() };
    expect(
      (
        await call("preview_pipeline_change", {
          ...input,
          value: { ...input.value, enabled: true },
        })
      ).refused,
    ).toMatch(/starts disabled/);
    const { preview, applied } = await change("pipeline", input);
    expect(preview.after.enabled).toBe(false);
    expect(preview.notes.join()).toContain("crm");
    expect(applied).toMatchObject({ applied: true, enabled: false });
    expect(
      (
        await call("apply_pipeline_change", {
          ...input,
          previewCode: preview.previewCode,
        })
      ).refused,
    ).toMatch(/already a pipeline/);
    // The secret isn't there yet.
    const enable = { action: "save", id: applied.id, value: { enabled: true } };
    expect((await change("pipeline", enable)).preview.refused).toMatch(
      /waiting for its secret/,
    );
    expect(writes).toHaveLength(1);
    stores["pipeline-credentials"] = [{ ...saved }];
    expect((await change("pipeline", enable)).applied.enabled).toBe(true);
  });

  it("say everything that is wrong, with its field", async () => {
    const { call } = toolsFor("administration");
    const value = definition();
    const { refused } = await call("preview_pipeline_change", {
      action: "save",
      value: { ...value, trigger: { ...value.trigger, operations: ["fly"] } },
    });
    expect(refused).toMatch(/publications\.0\.credential/);
    stores["pipeline-credentials"] = [{ ...saved }];
    expect(
      (
        await call("preview_pipeline_change", {
          action: "save",
          value: {
            ...value,
            trigger: { ...value.trigger, operations: ["fly"] },
          },
        })
      ).refused,
    ).toMatch(/trigger\.operations/);
  });

  it("hide the private part of an address, also in titles, and keep it", async () => {
    stores["pipeline-credentials"] = [{ ...saved }];
    const url = `https://api.example.com/items?key=${SECRET}`;
    const [publication] = definition(url).publications;
    stores.pipelines = [
      {
        ...definition(),
        id: "p1",
        enabled: false,
        updatedAt: stamp(),
        publications: [
          { ...publication, id: "r1", blockName: url.replace("https://", "") },
        ],
      },
    ];
    const { call, change } = toolsFor("administration");
    const shown = await call("get_pipeline", { id: "p1" });
    expect(shown.value.publications[0].partOfUrlHidden).toBe(true);
    const { preview, applied } = await change("pipeline", {
      action: "save",
      id: "p1",
      value: { ...shown.value, description: "New" },
    });
    expect(Object.keys(preview.changes)).toContain("description");
    expect(JSON.stringify([shown, preview, applied])).not.toContain(SECRET);
    expect(writes[0].data.publications[0].url).toBe(url);
    const sent = await call("preview_pipeline_change", {
      action: "save",
      id: "p1",
      value: { publications: definition(url).publications },
    });
    expect(sent.refused).toMatch(/can hold a key/);
    expect(sent.refused).not.toContain(SECRET);
  });

  it("tell what every type of credential needs", async () => {
    const { call } = toolsFor("read");
    for (const type of CREDENTIAL_TYPES) {
      const { settings } = await call("describe_credential_types", { type });
      expect(settings.length).toBeGreaterThan(0);
    }
    expect(
      (await call("describe_connectors", { system: "jira" })).operations.length,
    ).toBeGreaterThan(0);
  });

  it("connect a system with a guide: only simple questions, never the secret", async () => {
    const { call, change } = toolsFor("administration", ["admin"]);
    const [guide] = (await call("describe_connectors", { system: "jira" }))
      .guidedSetup;
    expect(guide.guide).toBe("jira");
    expect(guide.askThePerson.map((b: any) => b.name)).toEqual([
      "site",
      "account",
    ]);
    const save = (value: unknown) =>
      change("pipeline_credential", { action: "save", id: "jira", value });
    const answers = { site: "https://example.atlassian.net/jira/x" };
    for (const value of [
      { guide: "jira", answers: { ...answers, token: SECRET } },
      { guide: "jira", type: "basic", answers },
      { guide: "jira", answers: { site: "https://jira.example.com" } },
      { guide: "nope" },
      { type: "basic", answers },
    ]) {
      const { preview } = await save(value);
      expect(preview.refused).toBeTruthy();
      expect(preview.refused).not.toContain(SECRET);
    }
    // The account isn't known yet: the page asks for it.
    const { applied } = await save({ guide: "jira", answers });
    expect(applied.nextStep).toMatch(
      /https:\/\/bo\.example\.com\/admin\/connect-system\/n1/,
    );
    expect(applied.credential).toMatchObject({
      guide: "jira",
      answers: { site: "https://example.atlassian.net" },
      type: "basic",
    });
  });

  it("prepare Teams before anybody has made the workflow", async () => {
    const { change } = toolsFor("administration", ["admin"]);
    const { applied } = await change("pipeline_credential", {
      action: "save",
      id: "teams-channel",
      value: { guide: "teams-send", answers: { channel: "News" } },
    });
    expect(applied.nextStep).toMatch(/connect-system/);
    const { applied: pipeline } = await change("pipeline", {
      action: "save",
      value: {
        name: "To Teams",
        trigger: definition().trigger,
        publications: [
          {
            blockType: "connector",
            system: "teamsSend",
            operation: "sendMessage",
            credential: "teams-channel",
            values: { text: "Hello" },
          },
        ],
      },
    });
    expect(pipeline.id).toBeTruthy();
  });

  it("start nothing without Kestra, and need the run to repeat", async () => {
    stores.pipelines = [{ id: "p1", name: "x", trigger: {}, enabled: true }];
    const kestra = RunsBackend.Kestra;
    RunsBackend.Kestra = () => null;
    const db = {
      connection: {
        db: {
          collection: () => ({
            find: () => ({ toArray: async (): Promise<any[]> => [] }),
          }),
        },
      },
    };
    const { call } = toolsFor("administration", ["admin"], { ...payload, db });
    expect(
      (await call("control_pipeline_run", { action: "start", id: "p1" }))
        .refused,
    ).toMatch(/no connection to Kestra/);
    expect(
      (await call("control_pipeline_run", { action: "repeat", id: "p1" }))
        .refused,
    ).toMatch(/run is required/);
    RunsBackend.Kestra = kestra;
  });

  it("start on a whole event only: with less, a run would send empty records", async () => {
    stores.pipelines = [
      { id: "p1", name: "x", trigger: { type: "event" }, enabled: true },
      { id: "p2", name: "y", trigger: { type: "amqp" }, enabled: true },
    ];
    const kestra = RunsBackend.Kestra;
    const started: any[] = [];
    RunsBackend.Kestra = () =>
      ({
        StartByHand: async (id: string, inputs: object) => {
          started.push([id, inputs]);
          return "r1";
        },
      }) as any;
    try {
      const db = {
        connection: {
          db: {
            collection: () => ({
              find: () => ({ toArray: async (): Promise<any[]> => [] }),
            }),
          },
        },
      };
      const { call } = toolsFor("administration", ["admin"], {
        ...payload,
        db,
      });
      const start = (id: string, data: unknown) =>
        call("control_pipeline_run", { action: "start", id, data });
      const doc = { id: "1", title: "One" };
      for (const data of [{ doc }, { data: [doc] }, [doc], "x", null]) {
        expect((await start("p1", data)).refused).toMatch(/whole event/);
      }
      expect(started).toEqual([]);
      const event = { data: { operation: "create", doc } };
      expect(await start("p1", event)).toEqual({ run: "r1" });
      expect(await start("p2", { doc })).toEqual({ run: "r1" });
      expect(started).toEqual([
        ["p1", { event: JSON.stringify(event) }],
        ["p2", { message: JSON.stringify({ doc }) }],
      ]);
    } finally {
      RunsBackend.Kestra = kestra;
    }
  });
});

describe("Addresses", () => {
  it("lose their private part, in fields and in messages", () => {
    expect(
      HideUrls({ steps: [{ url: `https://u:${SECRET}@a.example.com/x#y` }] }),
    ).toEqual({
      steps: [{ url: "https://a.example.com/x", partOfUrlHidden: true }],
    });
    expect(
      HideUrlsInText(
        JSON.stringify({
          message: `GET "https://u:${SECRET}@a.example.com/x?k=${SECRET}" failed, see https://b.example.com/y.`,
        }),
      ),
    ).toBe(
      JSON.stringify({
        message:
          'GET "https://a.example.com/x" failed, see https://b.example.com/y.',
      }),
    );
  });
});

describe("Help tool", () => {
  it("has every page and its parts", async () => {
    const { call } = toolsFor("read", ["editor"]);
    for (const page of Object.keys(HELP_TITLES)) {
      const { parts } = await call("read_help", { page });
      expect(parts.length).toBeGreaterThan(0);
      const part = parts[parts.length - 1].id;
      expect((await call("read_help", { page, part })).id).toBe(part);
    }
    expect(
      (await call("read_help", { page: "pipelines", part: "nope" })).refused,
    ).toMatch(/no such part/);
  });
});
