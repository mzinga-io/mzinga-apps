import {
  Client,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import express from "express";
import type { Server } from "http";
import type { AddressInfo } from "net";
import { bySlugEndpoints } from "../../../src/endpoints/bySlugEndpoints";
import { McpEndpoints } from "../../../src/mcp/McpEndpoint";
import { McpSettings } from "../../../src/mcp/McpSettings";

const isAdmin = ({ req }: any) => Boolean(req.user?.roles?.includes("admin"));
const anyone = () => true;
const nobody = () => false;
const find = jest.fn(async () => ({ docs: [{ title: "SECRET-CONTENT" }] }));
/** What the access functions were given. */
const seen: any[] = [];

const collection = (slug: string, access: any, fields: any[]) => ({
  slug,
  access: {
    create: nobody,
    read: nobody,
    update: nobody,
    delete: nobody,
    readVersions: nobody,
    ...access,
  },
  admin: {},
  auth: false,
  endpoints: bySlugEndpoints,
  fields: [{ name: "id", type: "text" }, ...fields],
  labels: { singular: slug, plural: slug },
});

const payload = {
  db: { defaultIDType: "text" },
  find,
  findByID: find,
  config: {
    admin: { user: "users" },
    cookiePrefix: "mzinga",
    serverURL: "https://api.example.com",
    routes: { api: "/api", admin: "/admin" },
    globals: [],
    collections: [
      collection(
        "stories",
        {
          read: (args: any) => {
            seen.push({ user: args.req.user, data: args.data });
            return isAdmin(args) || { _status: { equals: "published" } };
          },
          create: isAdmin,
        },
        [
          { name: "title", type: "text" },
          { name: "notes", type: "text", access: { read: isAdmin } },
          { name: "internal", type: "text", hidden: true },
        ],
      ),
      collection("payload-preferences", { read: anyone }, []),
      collection("forms", { create: anyone }, [
        { name: "email", type: "email" },
      ]),
      collection("salaries", { read: isAdmin }, [
        { name: "amount", type: "number" },
      ]),
    ],
  },
} as any;

const USERS: Record<string, any> = {
  "api-clients API-Key admin": {
    roles: ["admin"],
    mcpAccess: "administration",
  },
  "api-clients API-Key reader": { roles: ["public"], mcpAccess: "read" },
  "api-clients API-Key none": { roles: ["admin"], mcpAccess: "none" },
  "api-clients API-Key old": { roles: ["admin"] },
};

const start = async (mode: any, env: Record<string, string>) => {
  const app = express();
  app.use(express.json());
  app.use((req: any, _res, next) => {
    req.payload = payload;
    const client = USERS[req.get("authorization")];
    if (client) {
      req.user = {
        id: "c1",
        name: "Assistant",
        collection: "api-clients",
        _strategy: "api-clients-key",
        ...client,
      };
    } else if (req.get("cookie")) {
      req.user = { id: "u1", collection: "users", roles: ["admin"] };
    }
    next();
  });
  for (const { path, method, handler } of McpEndpoints(mode, env)) {
    (app as any)[method](`/api${path}`, handler);
  }
  const server: Server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/mcp`,
    stop: async () => {
      const closed = new Promise((resolve) => server.close(resolve));
      server.closeAllConnections();
      await closed;
    },
  };
};

const connect = async (url: string, headers: Record<string, string> = {}) => {
  const client = new Client({ name: "test", version: "1" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(url), {
      requestInit: { headers },
    }),
  );
  return client;
};
const call = async (client: Client, name: string, args = {}) => {
  const result: any = await client.callTool({ name, arguments: args });
  const { text } = result.content[0];
  return {
    error: Boolean(result.isError),
    text,
    value: result.isError ? null : JSON.parse(text),
  };
};
const post = (url: string, headers: Record<string, string> = {}) =>
  fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      ...headers,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/list",
      params: {},
    }),
  });

describe("MCP settings", () => {
  it("is off by default, and one server for each mode", () => {
    const on = { MCP_PUBLIC_ENABLED: "true", MCP_BACKOFFICE_ENABLED: "true" };
    for (const mode of ["api", "backoffice", "realtime"] as const) {
      expect(McpEndpoints(mode, {})).toEqual([]);
    }
    expect(McpSettings.ServerFor("api", on)).toBe("public");
    expect(McpSettings.ServerFor("backoffice", on)).toBe("backoffice");
    expect(McpSettings.ServerFor("realtime", on)).toBeNull();
    expect(
      McpSettings.ServerFor("api", { MCP_BACKOFFICE_ENABLED: "1" }),
    ).toBeNull();
    expect(
      McpSettings.ServerFor("backoffice", { MCP_PUBLIC_ENABLED: "1" }),
    ).toBeNull();
  });

  it("gives no access to a client without a level, or with an unknown one", () => {
    expect(McpSettings.LevelOf({})).toBe("none");
    expect(McpSettings.LevelOf({ mcpAccess: "everything" })).toBe("none");
    expect(McpSettings.Allows("content", "read")).toBe(true);
    expect(McpSettings.Allows("content", "administration")).toBe(false);
  });
});

describe("Public MCP server", () => {
  let server: Awaited<ReturnType<typeof start>>;
  beforeAll(async () => {
    server = await start("api", { MCP_PUBLIC_ENABLED: "true" });
  });
  afterAll(() => server.stop());
  beforeEach(() => {
    find.mockClear();
    seen.length = 0;
  });

  it("has only the tools that describe the API", async () => {
    const client = await connect(server.url);
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([
      "describe_collection",
      "get_openapi",
      "list_collections",
    ]);
    expect(tools.every((t) => t.annotations?.readOnlyHint)).toBe(true);
    await client.close();
  });

  it("lists what an anonymous caller can use, and nothing else", async () => {
    const client = await connect(server.url);
    const { value } = await call(client, "list_collections");
    expect(value.collections.map((c: any) => c.name)).toEqual([
      "forms",
      "stories",
    ]);
    const stories = value.collections.find((c: any) => c.name === "stories");
    expect(new Set(stories.operations.map((o: any) => o.method))).toEqual(
      new Set(["GET"]),
    );
    await client.close();
  });

  it("describes the fields an anonymous caller can read", async () => {
    const client = await connect(server.url);
    const { text } = await call(client, "describe_collection", {
      name: "stories",
    });
    expect(text).toContain('"title"');
    expect(text).not.toContain('"notes"');
    expect(text).not.toContain('"internal"');
    expect(text).not.toContain("salaries");
    await client.close();
  });

  it("leaves out endpoints that a collection adds, when the caller can't use them", async () => {
    const client = await connect(server.url);
    const { value } = await call(client, "get_openapi");
    expect(
      Object.keys(value.paths).filter((p) => p.includes("byslug")),
    ).toEqual(["/stories/byslug/{slug}"]);
    await client.close();
  });

  it("leaves out internal collections", async () => {
    const client = await connect(server.url);
    const { text } = await call(client, "get_openapi");
    expect(text).not.toContain("/payload-preferences");
    await client.close();
  });

  it("answers the same for a collection that is closed and one that doesn't exist", async () => {
    const client = await connect(server.url);
    const closed = await call(client, "describe_collection", {
      name: "salaries",
    });
    const missing = await call(client, "describe_collection", {
      name: "nothing",
    });
    expect(closed.error).toBe(true);
    expect(closed).toEqual(missing);
    await client.close();
  });

  it("ignores every credential", async () => {
    // Not from the memory of the tests before: a new server.
    const fresh = await start("api", { MCP_PUBLIC_ENABLED: "true" });
    const admin = await connect(fresh.url, {
      Authorization: "api-clients API-Key admin",
    });
    const first = await call(admin, "get_openapi");
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every(({ user }) => user === null)).toBe(true);
    await admin.close();
    await fresh.stop();
    const anonymous = await connect(server.url);
    expect((await call(anonymous, "get_openapi")).text).toBe(first.text);
    expect(first.text).not.toContain("salaries");
    await anonymous.close();
  });

  it("never reads a document", async () => {
    const client = await connect(server.url);
    const answers = [
      await call(client, "list_collections"),
      await call(client, "get_openapi"),
      await call(client, "describe_collection", { name: "stories" }),
    ];
    expect(find).not.toHaveBeenCalled();
    expect(JSON.stringify(answers)).not.toContain("SECRET-CONTENT");
    await client.close();
  });

  it("refuses pages of other sites", async () => {
    expect(
      (await post(server.url, { Origin: "https://evil.example" })).status,
    ).toBe(403);
    expect((await post(server.url, { Origin: "null" })).status).toBe(403);
    expect(
      (await post(server.url, { Origin: "https://api.example.com" })).status,
    ).toBe(200);
    expect((await post(server.url)).status).toBe(200);
  });

  it("lets nobody keep a connection open", async () => {
    const client = new Client(
      { name: "test", version: "1" },
      { versionNegotiation: { mode: { pin: "2026-07-28" } } },
    );
    await client.connect(
      new StreamableHTTPClientTransport(new URL(server.url)),
    );
    await expect(client.listen({ toolsListChanged: true })).rejects.toThrow(
      /limit/i,
    );
    await client.close();
  });

  it.each(["GET", "DELETE"])("has no sessions (%s)", async (method) => {
    expect((await fetch(server.url, { method })).status).toBe(405);
  });
});

describe("Backoffice MCP server", () => {
  let server: Awaited<ReturnType<typeof start>>;
  beforeAll(async () => {
    server = await start("backoffice", { MCP_BACKOFFICE_ENABLED: "true" });
  });
  afterAll(() => server.stop());

  it("needs the key of an API client: a login cookie isn't enough", async () => {
    for (const headers of [
      {},
      { Cookie: "mzinga-token=x" },
      { Authorization: "Bearer x" },
    ]) {
      const res = await post(server.url, headers as any);
      expect(res.status).toBe(401);
      expect(res.headers.get("www-authenticate")).toContain("api-clients");
    }
  });

  it.each(["none", "old"])(
    "refuses a client without a level (%s)",
    async (key) => {
      const res = await post(server.url, {
        Authorization: `api-clients API-Key ${key}`,
      });
      expect(res.status).toBe(403);
    },
  );

  it("shows each client what its roles allow", async () => {
    const names = async (key: string) => {
      const client = await connect(server.url, {
        Authorization: `api-clients API-Key ${key}`,
      });
      const { value } = await call(client, "list_collections");
      await client.close();
      return value.collections.map((c: any) => c.name);
    };
    expect(await names("admin")).toEqual([
      "forms",
      "payload-preferences",
      "salaries",
      "stories",
    ]);
    expect(await names("reader")).toEqual([
      "forms",
      "payload-preferences",
      "stories",
    ]);
  });

  it("doesn't take the MCP message for the data of a document", async () => {
    seen.length = 0;
    const client = await connect(server.url, {
      Authorization: "api-clients API-Key admin",
    });
    await call(client, "list_collections");
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every(({ data }) => data === undefined)).toBe(true);
    await client.close();
  });

  it("says who the caller is", async () => {
    const client = await connect(server.url, {
      Authorization: "api-clients API-Key reader",
    });
    expect((await call(client, "who_am_i")).value).toEqual({
      client: "Assistant",
      roles: ["public"],
      mcpAccess: "read",
    });
    await client.close();
  });
});
