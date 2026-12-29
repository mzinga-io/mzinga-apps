import * as deliveries from "../../../src/management/deliveriesEndpoints";
import * as instances from "../../../src/management/instancesEndpoints";
import { CreateBackofficeServer } from "../../../src/mcp/McpServers";
import { AddOperationTools } from "../../../src/mcp/OperationTools";
import { AddRecordTools } from "../../../src/mcp/RecordTools";

jest.mock("../../../src/management/instancesEndpoints", () => ({
  listInstances: jest.fn(),
  restartInstances: jest.fn(),
}));
jest.mock("../../../src/management/deliveriesEndpoints", () => ({
  getDelivery: jest.fn(),
  getDeliveryStats: jest.fn(),
  listDeliveries: jest.fn(),
  replayDelivery: jest.fn(),
}));

const text = (name: string, more = {}) => ({ name, type: "text", ...more });
const anyone = () => true;
const config = (slug: string, more: any = {}) => ({
  slug,
  access: { create: anyone, read: anyone, update: anyone, delete: anyone },
  admin: { useAsTitle: "title" },
  fields: [text("title"), text("internal", { hidden: true })],
  hooks: {},
  ...more,
});
const drafts = { versions: { drafts: {} } };

let docs: Record<string, any[]>;
let calls: any[];
let payload: any;

beforeEach(() => {
  jest.clearAllMocks();
  calls = [];
  docs = {
    stories: [{ id: "s1", title: "One", _status: "published", updatedAt: "1" }],
    users: [
      { id: "u1", email: "a@example.com", roles: ["editor"], updatedAt: "1" },
    ],
    recipes: [],
  };
  const collections = Object.fromEntries(
    [
      config("stories", drafts),
      config("news", {
        ...drafts,
        custom: { publishByLanguage: true },
        fields: [
          text("title", { localized: true }),
          text("publishedLanguages", { hasMany: true }),
        ],
      }),
      config("tags"),
      config("media", { upload: { staticDir: "/nowhere" } }),
      config("users", {
        auth: {},
        fields: [text("email"), text("firstName"), text("roles")],
      }),
      config("api-clients"),
      config("roles"),
      config("audit-log"),
      config("payload-preferences"),
      config("scheduled-tasks", {
        access: {
          create: () => false,
          update: () => ({ id: { equals: "x" } }),
        },
      }),
    ].map((c) => [c.slug, { config: c }]),
  );
  const log =
    (name: string, answer: (args: any) => any) => async (args: any) => {
      calls.push({ name, ...args });
      return answer(args);
    };
  payload = {
    secret: "test-only",
    collections,
    config: {
      collections: Object.values(collections).map((c: any) => c.config),
      localization: {
        localeCodes: ["en", "it"],
        locales: [{ code: "en" }, { code: "it" }],
      },
    },
    find: log("find", ({ collection, where }) => {
      const id = where?.id?.equals ?? where?.and?.[0]?.id?.equals;
      const found = (docs[collection] || []).filter(
        (d) =>
          (!id || d.id === id) &&
          (!where?.and?.[1]?.id || where.and[1].id.equals === d.id),
      );
      return { docs: found, totalDocs: found.length, totalPages: 1 };
    }),
    findVersions: log("findVersions", () => ({ docs: [], totalPages: 0 })),
    create: log("create", ({ data }) => ({ id: "n", updatedAt: "2", ...data })),
    update: log("update", ({ id, data }) => ({ id, updatedAt: "2", ...data })),
    delete: log("delete", () => ({})),
    restoreVersion: log("restoreVersion", ({ id }) => ({ id })),
    logger: { error: jest.fn() },
  };
});

const toolsFor = (level: any, roles = ["admin"]) => {
  const tools: Record<string, any> = {};
  const req: any = {
    payload,
    user: { id: "c1", collection: "api-clients", roles },
  };
  const caller = { id: "c1", name: "Assistant", roles, level };
  CreateBackofficeServer(
    async () => ({}) as any,
    caller,
    (server) => {
      (server as any).registerTool = (name: string, cfg: any, cb: any) => {
        tools[name] = { config: cfg, cb };
      };
      AddRecordTools(server, req, caller);
      AddOperationTools(server, req, caller);
    },
  );
  const call = async (name: string, input = {}) => {
    const { isError, content } = await tools[name].cb(input);
    return isError ? { refused: content[0].text } : JSON.parse(content[0].text);
  };
  return { names: Object.keys(tools), tools, call };
};
const changes = () =>
  calls.filter(({ name }) => !["find", "findVersions"].includes(name));

describe("the tools", () => {
  it("are those of the level and the roles", () => {
    const read = toolsFor("read", ["editor"]);
    expect(read.names).toEqual([
      "search_documents",
      "get_document",
      "list_versions",
      "read_file",
    ]);
    expect(
      Object.values(read.tools).every((t) => t.config.annotations.readOnlyHint),
    ).toBe(true);
    const content = toolsFor("content", ["editor"]).names;
    expect(content).toContain("publish_document");
    expect(content.join()).not.toMatch(/record|restart|replay|audit/);
    expect(toolsFor("content").names).not.toContain("restart_mzinga");
    expect(toolsFor("administration").names).toEqual(
      expect.arrayContaining(["apply_record_change", "restart_mzinga"]),
    );
  });

  it("know a collection that was added while Mzinga runs", async () => {
    const { call } = toolsFor("content");
    const asked = { collection: "recipes" };
    expect((await call("search_documents", asked)).refused).toMatch(
      /Not found/,
    );
    payload.collections.recipes = { config: config("recipes") };
    expect(await call("search_documents", asked)).toMatchObject({ total: 0 });
  });

  it("always work as the caller", async () => {
    const { call } = toolsFor("administration");
    await call("search_documents", { collection: "stories" });
    await call("get_document", { collection: "stories", id: "s1" });
    await call("list_versions", { collection: "stories", id: "s1" });
    await call("save_document", { collection: "tags", data: { title: "x" } });
    await call("delete_document", {
      collection: "stories",
      id: "s1",
      updatedAt: "1",
    });
    expect(calls.length).toBeGreaterThan(4);
    for (const { overrideAccess, user } of calls) {
      expect(overrideAccess).toBe(false);
      expect(user.id).toBe("c1");
    }
  });
});

describe("what stays out", () => {
  it.each(["roles", "audit-log", "payload-preferences", "constructor"])(
    "the general tools don't open %s",
    async (collection) => {
      const { call } = toolsFor("administration");
      expect(
        (await call("search_documents", { collection })).refused,
      ).toBeDefined();
      expect(
        (await call("save_document", { collection, data: {} })).refused,
      ).toBeDefined();
      expect(calls).toEqual([]);
    },
  );

  it.each([
    { where: { hash: { exists: true } } },
    { where: { internal: { like: "a" } } },
    { where: { "author.resetPasswordToken": { like: "a" } } },
    { where: { author__salt: { like: "a" } } },
    { where: { or: [{ and: [{ apiKeyIndex: { exists: true } }] }] } },
    { where: { AND: [{ hash: { exists: true } }] } },
    { sort: "-resetPasswordToken" },
    { where: ["hash"] },
  ])("no search by hidden fields: %j", async (search) => {
    const { call } = toolsFor("read");
    expect(
      (await call("search_documents", { collection: "stories", ...search }))
        .refused,
    ).toBeDefined();
    expect(calls).toEqual([]);
  });

  it("logins aren't shown or changed", async () => {
    Object.assign(docs.users[0], { apiKey: "KEY", resetPasswordToken: "T" });
    const { call } = toolsFor("administration");
    const { document } = await call("get_document", {
      collection: "users",
      id: "u1",
    });
    expect(document).toEqual({
      id: "u1",
      email: "a@example.com",
      roles: ["editor"],
      updatedAt: "1",
    });
    for (const value of [
      { password: "x" },
      { email: "b@example.com" },
      { enableAPIKey: true },
      { resetPasswordToken: "x" },
    ]) {
      expect(
        (
          await call("preview_record_change", {
            action: "save",
            collection: "users",
            id: "u1",
            value,
          })
        ).refused,
      ).toMatch(/logins aren't changed/);
    }
    expect(
      (
        await call("preview_record_change", {
          action: "save",
          collection: "api-clients",
          value: { title: "x" },
        })
      ).refused,
    ).toMatch(/by a person/);
  });
});

describe("content", () => {
  it("is saved as a draft, and publishing is another tool", async () => {
    const { call } = toolsFor("content");
    await call("save_document", {
      collection: "stories",
      id: "s1",
      data: { title: "Two" },
    });
    expect(changes()[0]).toMatchObject({
      draft: true,
      data: { title: "Two", _status: "draft" },
    });
    expect(
      (
        await call("save_document", {
          collection: "stories",
          data: { _status: "published" },
        })
      ).refused,
    ).toMatch(/publish_document/);
  });

  it("isn't changed when somebody else changed it since", async () => {
    const { call } = toolsFor("content");
    const old = { collection: "stories", id: "s1", updatedAt: "0" };
    for (const [tool, more] of [
      ["save_document", { data: { title: "x" } }],
      ["publish_document", { action: "publish" }],
      ["restore_version", { versionId: "v" }],
      ["delete_document", {}],
    ] as const) {
      expect((await call(tool, { ...old, ...more })).refused).toMatch(
        /Nothing was changed/,
      );
    }
    expect(changes()).toEqual([]);
  });

  it("is published by language where the collection does so", async () => {
    docs.news = [{ id: "n1", updatedAt: "1" }];
    const { call } = toolsFor("content");
    const publish = (more: object) =>
      call("publish_document", {
        collection: "news",
        id: "n1",
        updatedAt: "1",
        ...more,
      });
    expect((await publish({ action: "publish" })).refused).toMatch(/language/);
    await publish({ action: "publish", language: "it" });
    await publish({ action: "publish", allLanguages: true });
    await publish({ action: "unpublish", language: "it" });
    await publish({ action: "unpublish", allLanguages: true });
    expect(
      changes().map(({ data, locale, context }) => [
        data._status,
        locale,
        context.publish,
      ]),
    ).toEqual([
      ["published", "it", "language"],
      ["published", undefined, "all"],
      ["published", "it", "remove"],
      ["draft", undefined, undefined],
    ]);
    // The audit log still knows the tool.
    expect(changes()[0].context.mzingaAuditDetails).toEqual({
      via: "mcp",
      tool: "publish_document",
    });
  });

  it("tells about fields that don't exist, and languages", async () => {
    const { call } = toolsFor("content");
    const save = (more: object) =>
      call("save_document", { collection: "tags", data: {}, ...more });
    expect((await save({ data: { nope: 1 } })).refused).toMatch(/exist/);
    expect((await save({ language: "xx" })).refused).toMatch(/en, it/);
  });

  it("takes files with a plain name and real base64 only", async () => {
    const { call } = toolsFor("content");
    const upload = (file: object) =>
      call("upload_file", {
        collection: "media",
        file: {
          name: "a.txt",
          mimeType: "text/plain",
          base64: "aGk=",
          ...file,
        },
      });
    await upload({ name: "../../etc/a.txt" });
    expect(changes()[0].file).toMatchObject({ name: "a.txt", size: 2 });
    expect((await upload({ base64: "data:x;base64,aGk=" })).refused).toMatch(
      /base64/,
    );
    expect((await upload({ name: ".env" })).refused).toMatch(/name/);
    expect(
      (await call("save_document", { collection: "media", data: {} })).refused,
    ).toMatch(/upload_file/);
  });
});

describe("records of administration", () => {
  it("need a preview, and tell what changes", async () => {
    const { call } = toolsFor("administration");
    expect(
      (await call("save_document", { collection: "users", data: {} })).refused,
    ).toMatch(/preview_record_change/);
    const change = {
      action: "save",
      collection: "users",
      id: "u1",
      value: { firstName: "New" },
    };
    const preview = await call("preview_record_change", change);
    expect(preview.changes).toEqual([
      { field: "firstName", before: null, after: "New" },
    ]);
    expect(changes()).toEqual([]);
    const { previewCode } = preview;
    // The code isn't good for the same change in another collection.
    expect(
      (
        await call("apply_record_change", {
          ...change,
          value: { firstName: "Other" },
          previewCode,
        })
      ).refused,
    ).toMatch(/Nothing was changed/);
    expect(
      (await call("apply_record_change", { ...change, previewCode })).applied,
    ).toBe(true);
  });

  it("give a new user a password that nobody is told", async () => {
    const { call } = toolsFor("administration");
    const change = {
      action: "save",
      collection: "users",
      value: { email: "n@example.com", firstName: "N" },
    };
    const preview = await call("preview_record_change", change);
    expect(preview.note).toMatch(/Forgot password/);
    const applied = await call("apply_record_change", {
      ...change,
      previewCode: preview.previewCode,
    });
    const { password } = changes()[0].data;
    expect(password.length).toBeGreaterThan(40);
    expect(JSON.stringify([preview, applied])).not.toContain(password);
  });

  it("follow the access of the collection", async () => {
    docs["scheduled-tasks"] = [{ id: "t1", updatedAt: "1" }];
    const { call } = toolsFor("administration");
    const change = {
      action: "save",
      collection: "scheduled-tasks",
      value: { title: "x" },
    };
    expect((await call("preview_record_change", change)).refused).toMatch(
      /roles/,
    );
    expect(
      (await call("preview_record_change", { ...change, id: "t1" })).refused,
    ).toMatch(/roles/);
  });
});

describe("operations", () => {
  const running = (ids: string[], restartSupported = true) =>
    (instances.listInstances as jest.Mock).mockImplementation(
      async (_req, res) =>
        res.status(200).json({
          instances: ids.map((id) => ({ id })),
          pendingRestart: [],
          restartSupported,
        }),
    );

  it("restart only with the code of the first call, once", async () => {
    const restart = instances.restartInstances as jest.Mock;
    restart.mockImplementation(async (_req, res) =>
      res.status(202).json({ operationId: "o" }),
    );
    running(["a", "b"]);
    const { call } = toolsFor("administration");
    const { confirmationCode, restarted } = await call("restart_mzinga");
    expect(restarted).toBe(false);
    expect(
      (await call("restart_mzinga", { confirmationCode: "x.y" })).refused,
    ).toMatch(/Nothing was restarted/);
    expect(restart).not.toHaveBeenCalled();
    expect(await call("restart_mzinga", { confirmationCode })).toMatchObject({
      restarted: true,
      operationId: "o",
    });
    running(["c", "d"]);
    expect(
      (await call("restart_mzinga", { confirmationCode })).refused,
    ).toMatch(/Nothing was restarted/);
    running(["a"], false);
    expect((await call("restart_mzinga")).refused).toMatch(/Kubernetes/);
  });

  it("show deliveries without the private part of an address", async () => {
    (deliveries.listDeliveries as jest.Mock).mockImplementation(
      async (_req, res) =>
        res.status(200).json({
          docs: [{ lastError: "POST https://x.example.com/a?sig=KEY failed" }],
        }),
    );
    const { call } = toolsFor("read");
    const answer = await call("list_deliveries", { status: "dead" });
    expect(JSON.stringify(answer)).toContain("https://x.example.com/a");
    expect(JSON.stringify(answer)).not.toContain("KEY");
  });
});
