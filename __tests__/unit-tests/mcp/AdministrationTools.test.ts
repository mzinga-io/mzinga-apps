import { CreateBackofficeServer } from "../../../src/mcp/McpServers";
import { AddAdministrationTools } from "../../../src/mcp/AdministrationTools";
import * as entities from "../../../src/management/entitiesEndpoints";

jest.mock("../../../src/management/entitiesEndpoints", () => ({
  ...jest.requireActual("../../../src/management/entitiesEndpoints"),
  getEntity: jest.fn(),
  putEntity: jest.fn(),
  deleteEntity: jest.fn(),
}));

const SECRET = "whsec_generated";
let stores: Record<string, any[]>;
let writes: any[];
let clock = 0;

const matches = (doc: any, where: any) =>
  Object.entries(where || {}).every(([field, test]: any) =>
    test.in
      ? [doc[field]].flat().some((v) => test.in.includes(v))
      : doc[field] === test.equals,
  );
const stamp = () => new Date(1_800_000_000_000 + ++clock * 1000).toISOString();

const collectionConfig = {
  slug: "stories",
  access: {},
  fields: [{ name: "title", type: "text" }],
};
const payload = {
  secret: "test-only",
  config: { collections: [collectionConfig], graphQL: { disable: true } },
  collections: {
    stories: { config: collectionConfig },
    "api-clients": {},
    "access-rules": {},
  },
  find: async ({ collection, where }: any) => {
    const docs = (stores[collection] || []).filter((d) => matches(d, where));
    return { docs, totalDocs: docs.length };
  },
  create: async (args: any) => {
    writes.push(args);
    const doc = { id: "new1", updatedAt: stamp(), ...args.data };
    (stores[args.collection] = stores[args.collection] || []).push(doc);
    // What the collection does when signing is turned on.
    if (doc.signingEnabled && args.context) {
      args.context.mzingaResponseExtras = { secret: SECRET };
    }
    return doc;
  },
  update: async (args: any) => {
    writes.push(args);
    const doc = stores[args.collection].find((d) => d.id === args.id);
    return Object.assign(doc, args.data, { updatedAt: stamp() });
  },
  delete: async (args: any) => {
    writes.push(args);
    stores[args.collection] = stores[args.collection].filter(
      (d) => d.id !== args.id,
    );
  },
  logger: { error: jest.fn() },
} as any;

/** The tools as registered for a caller, called without a connection. */
const toolsFor = (level: any, roles = ["admin"], id = "c1") => {
  const tools: Record<string, any> = {};
  const req: any = {
    payload,
    user: { id, collection: "api-clients", name: "Assistant", roles },
  };
  const caller = { id, name: "Assistant", roles, level };
  CreateBackofficeServer(
    async () => ({}) as any,
    caller,
    (server) => {
      const register = server.registerTool.bind(server) as any;
      (server as any).registerTool = (name: string, config: any, cb: any) => {
        tools[name] = { config, cb };
        return register(name, config, cb);
      };
      AddAdministrationTools(server, req, caller);
    },
  );
  const call = async (name: string, input = {}) => {
    const { isError, content } = await tools[name].cb(input);
    return isError ? { refused: content[0].text } : JSON.parse(content[0].text);
  };
  return { tools, call };
};

const role = {
  action: "save",
  id: "translator",
  value: { label: "Translator", capabilities: { adminPanel: true } },
};
const subscription = (url: string, value = {}) => ({
  action: "save",
  id: "out",
  value: {
    collection: "stories",
    events: ["afterChange"],
    target: { type: "http", url },
    ...value,
  },
});

beforeEach(() => {
  stores = {};
  writes = [];
  jest.clearAllMocks();
});

describe("Administration tools", () => {
  it("are there for the admin role only, and change only with the level", () => {
    expect(Object.keys(toolsFor("administration", ["editor"]).tools)).toEqual(
      [],
    );
    const read = Object.values(toolsFor("read").tools);
    expect(read.length).toBe(6);
    expect(read.every((t) => t.config.annotations.readOnlyHint)).toBe(true);
    expect(Object.keys(toolsFor("content").tools).length).toBe(6);
    const { tools } = toolsFor("administration");
    expect(Object.keys(tools).filter((n) => n.startsWith("apply_"))).toEqual([
      "apply_role_change",
      "apply_access_rule_change",
      "apply_event_subscription_change",
      "apply_custom_entity_change",
    ]);
    expect(tools.apply_role_change.config.annotations.destructiveHint).toBe(
      true,
    );
  });

  it("preview without a change, then apply as the caller", async () => {
    const { call } = toolsFor("administration");
    const preview = await call("preview_role_change", role);
    expect(preview.operation).toBe("create");
    expect(writes).toEqual([]);
    const { previewCode } = preview;
    const applied = await call("apply_role_change", { ...role, previewCode });
    expect(applied.role).toMatchObject({
      id: "translator",
      capabilities: { adminPanel: true, contentWrite: false },
    });
    expect(writes).toHaveLength(1);
    expect(writes[0]).toMatchObject({
      overrideAccess: false,
      user: { id: "c1" },
    });
    expect(writes[0].req.context).toEqual({
      mzingaAuditDetails: { via: "mcp", tool: "apply_role_change" },
    });
  });

  it("apply nothing else than what was previewed", async () => {
    const { call } = toolsFor("administration");
    const { previewCode } = await call("preview_role_change", role);
    const other = { ...role, value: { capabilities: { contentWrite: true } } };
    const refused = /Nothing was changed/;
    for (const input of [
      { ...other, previewCode },
      { ...role, id: "someone", previewCode },
      { ...role, previewCode: "" },
    ]) {
      expect((await call("apply_role_change", input)).refused).toMatch(refused);
    }
    const second = toolsFor("administration", ["admin"], "c2");
    expect(
      (await second.call("apply_role_change", { ...role, previewCode }))
        .refused,
    ).toMatch(refused);
    // Someone else made it in the meantime.
    stores.roles = [{ id: "translator", updatedAt: stamp() }];
    expect(
      (await call("apply_role_change", { ...role, previewCode })).refused,
    ).toMatch(refused);
    expect(writes).toEqual([]);
  });

  it("leave built-in roles and roles in use alone", async () => {
    const { call } = toolsFor("administration");
    expect(
      (await call("preview_role_change", { ...role, id: "admin" })).refused,
    ).toMatch(/Built-in/);
    stores.roles = [{ id: "translator" }];
    stores.users = [{ id: "u1", roles: "translator" }];
    expect(
      (
        await call("preview_role_change", {
          action: "delete",
          id: "translator",
        })
      ).refused,
    ).toMatch(/1 users/);
  });

  it("never give a signing secret", async () => {
    const { call } = toolsFor("administration");
    const change = subscription("https://hooks.example.com/in", {
      signing: { enabled: true },
    });
    const preview = await call("preview_event_subscription_change", change);
    const applied = await call("apply_event_subscription_change", {
      ...change,
      previewCode: preview.previewCode,
    });
    expect(applied.applied).toBe(true);
    expect(applied.nextStep).toMatch(/backoffice/);
    expect(JSON.stringify([preview, applied])).not.toContain(SECRET);
  });

  it.each([
    "https://hooks.example.com/in?code=TOPSECRET",
    "https://me:TOPSECRET@hooks.example.com/in",
    "https://hooks.example.com/in#TOPSECRET",
    "TOPSECRET",
  ])(
    "refuse an address that can hold a key, without repeating it",
    async (url) => {
      const { call } = toolsFor("administration");
      const { refused } = await call(
        "preview_event_subscription_change",
        subscription(url),
      );
      expect(refused).toMatch(/backoffice/);
      expect(refused).not.toContain("TOPSECRET");
    },
  );

  it("hide the key in a saved address, and keep it", async () => {
    stores["event-subscriptions"] = [
      {
        id: "s1",
        key: "out",
        collectionSlug: "stories",
        events: ["afterChange"],
        targetType: "http",
        url: "https://hooks.example.com/in?code=TOPSECRET",
        envelopeVersion: "2",
        updatedAt: stamp(),
      },
    ];
    const { call } = toolsFor("administration");
    const list = await call("list_event_subscriptions");
    expect(list.docs[0].target).toEqual({
      type: "http",
      url: "https://hooks.example.com/in",
      partOfUrlHidden: true,
    });
    const change = subscription("https://hooks.example.com/in", {
      description: "New",
    });
    const preview = await call("preview_event_subscription_change", change);
    const applied = await call("apply_event_subscription_change", {
      ...change,
      previewCode: preview.previewCode,
    });
    expect(JSON.stringify([list, preview, applied])).not.toContain("TOPSECRET");
    expect(writes[0].data).toMatchObject({
      description: "New",
      url: "https://hooks.example.com/in?code=TOPSECRET",
    });
  });

  it("leave the subscriptions of pipelines alone", async () => {
    stores["event-subscriptions"] = [
      {
        id: "s1",
        key: "out",
        managedBy: "pipeline:p1",
        targetType: "rabbitmq",
      },
    ];
    const { refused } = await toolsFor("administration").call(
      "preview_event_subscription_change",
      { action: "delete", id: "out" },
    );
    expect(refused).toMatch(/managed by/);
  });

  it("tell an unexpected error without its text", async () => {
    const find = payload.find;
    payload.find = async () => {
      throw new Error("mongodb at 10.0.0.1");
    };
    const { refused } = await toolsFor("read").call("list_access_rules");
    payload.find = find;
    expect(refused).toMatch(/Unexpected error/);
    expect(refused).not.toContain("10.0.0.1");
  });
});

describe("Custom entity tools", () => {
  const get = entities.getEntity as jest.Mock;
  const put = entities.putEntity as jest.Mock;
  const existing = { slug: "books", name: "Books", status: "published" };
  const change = (value: any) => ({ action: "save", id: "books", value });
  const answerPut = (destructive: boolean) =>
    put.mockImplementation(async (req: any, res: any) => {
      res
        .status(200)
        .json(
          req.query.dryRun
            ? { dryRun: true, operation: "update", changes: [], destructive }
            : { ...existing, definition: { fields: [] } },
        );
    });
  const found = () =>
    get.mockImplementation(async (_req: any, res: any) => {
      res.set("ETag", '"e1"');
      res.status(200).json(existing);
    });

  it("start a new entity as a draft", async () => {
    get.mockImplementation(async (_req: any, res: any) =>
      res.status(404).json({ errors: [{ message: "Entity not found" }] }),
    );
    answerPut(false);
    const { call } = toolsFor("administration");
    const definition = { fields: [] };
    expect(
      (
        await call(
          "preview_custom_entity_change",
          change({ definition, status: "published" }),
        )
      ).refused,
    ).toMatch(/draft/);
    await call("preview_custom_entity_change", change({ definition }));
    expect(put.mock.calls[0][0].body.status).toBe("draft");
    expect(put.mock.calls[0][0].query).toEqual({ dryRun: "true" });
  });

  it("lose data and restart only when asked", async () => {
    found();
    answerPut(true);
    const { call } = toolsFor("administration");
    const input = change({ definition: { fields: [] } });
    const { previewCode, warning } = await call(
      "preview_custom_entity_change",
      input,
    );
    expect(warning).toMatch(/acceptDataLoss/);
    const apply = { ...input, previewCode };
    expect((await call("apply_custom_entity_change", apply)).refused).toMatch(
      /loses data/,
    );
    const written = () =>
      put.mock.calls.map(([req]) => req).filter((req) => !req.query.dryRun);
    expect(written()).toEqual([]);
    expect(
      await call("apply_custom_entity_change", {
        ...apply,
        acceptDataLoss: true,
      }),
    ).toMatchObject({ applied: true });
    expect(written()[0].query).toEqual({ allowDestructive: "true" });
    expect(written()[0].headers).toEqual({ "if-match": '"e1"' });
    await call("apply_custom_entity_change", {
      ...apply,
      acceptDataLoss: true,
      restart: true,
    });
    expect(written()[1].query.restart).toBe("true");
  });
});
