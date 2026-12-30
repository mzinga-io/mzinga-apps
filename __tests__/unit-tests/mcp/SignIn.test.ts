import {
  Client,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import { createHash } from "crypto";
import express from "express";
import type { AddressInfo } from "net";
import McpAssistants from "../../../src/collections/McpAssistants";
import { McpEndpoints } from "../../../src/mcp/McpEndpoint";
import {
  IsAllowedRedirect,
  IsClientId,
  IsPublicAddress,
  IsRedirectUri,
  PublicLookup,
  ReadAssistantClient,
} from "../../../src/mcp/signin/AssistantClient";
import { TakeAssistantToken } from "../../../src/mcp/signin/SignInEndpoints";
import { RegisterSignInMetadata } from "../../../src/mcp/signin/SignInMetadata";
import {
  LIFETIME_MS,
  type SignInCollection,
  SignInStore,
} from "../../../src/mcp/signin/SignInStore";

const CLIENT_ID = "https://assistant.example.com/oauth/client.json";
const CLIENT = {
  client_id: CLIENT_ID,
  client_name: "Helper",
  redirect_uris: [
    "https://assistant.example.com/callback",
    "http://127.0.0.1/callback",
  ],
};
const REDIRECT = "https://assistant.example.com/callback";
const VERIFIER = "v".repeat(50);
const CHALLENGE = createHash("sha256").update(VERIFIER).digest("base64url");

/** The few operations of MongoDB that the store uses. */
const memory = () => {
  const entries = new Map<string, any>();
  const matches = (entry: any, filter: any) =>
    Object.entries(filter).every(([path, wanted]: [string, any]) => {
      const value = path.split(".").reduce((v, key) => v?.[key], entry);
      if (wanted?.$gt) return value > wanted.$gt;
      if (wanted?.$exists === false) return value === undefined;
      return value === wanted;
    });
  const first = (filter: any) =>
    Array.from(entries.values()).find((entry) => matches(entry, filter));
  const collection: SignInCollection = {
    createIndex: async () => undefined,
    insertOne: async (doc) => entries.set(doc._id, doc),
    findOne: async (filter) => {
      const entry = first(filter);
      return entry ? { ...entry } : null;
    },
    updateOne: async (filter, update: any) =>
      Object.assign(first(filter) || {}, update.$set),
    findOneAndUpdate: async (filter, update: any) => {
      const entry = first(filter);
      return entry ? { ...Object.assign(entry, update.$set) } : null;
    },
    findOneAndDelete: async (filter) => {
      const entry = first(filter);
      if (entry) entries.delete(entry._id);
      return entry || null;
    },
    deleteMany: async (filter) =>
      entries.forEach(
        (entry, id) => matches(entry, filter) && entries.delete(id),
      ),
  };
  return { entries, collection };
};

let now: number;
let users: Record<string, any>;
let assistants: Map<string, any>;
let db: ReturnType<typeof memory>;
let server: { url: string; stop: () => Promise<void> };
let readClient: jest.Mock;
/** What the other sign-ins of Mzinga saw as Authorization. */
let seenByOthers: (string | undefined)[];

/** As core gives a person: without what belongs to the password. */
const strip = (user: any) => {
  const shown = { ...user };
  delete shown.salt;
  delete shown.hash;
  return shown;
};

const start = async () => {
  const app = express();
  const config: any = {
    routes: { api: "/api", admin: "/admin" },
    collections: [],
    globals: [],
    cookiePrefix: "mzinga",
  };
  const payload: any = {
    config,
    collections: {
      users: {
        config: {
          access: {
            admin: ({ req }: any) =>
              req.user?.roles?.includes("editor") ||
              req.user?.roles?.includes("admin"),
          },
        },
      },
    },
    db: {
      defaultIDType: "text",
      findOne: async ({ where }: any) => users[where.id.equals] || null,
      updateOne: async ({ id, data }: any) =>
        Object.assign(assistants.get(id) || {}, data),
    },
    findByID: async ({ collection, id }: any) =>
      collection === "users"
        ? users[id]
          ? strip(users[id])
          : null
        : assistants.get(id) || null,
    create: async ({ data, user }: any) => {
      const doc = { id: `a${assistants.size + 1}`, by: user.id, ...data };
      assistants.set(doc.id, doc);
      return doc;
    },
    delete: async ({ id }: any) => {
      if (!assistants.delete(id)) throw new Error("Not found");
    },
  };
  RegisterSignInMetadata(app, () => config);
  app.use("/admin", (_req, res) => {
    res.send("The backoffice");
  });
  app.use(express.json(), express.urlencoded({ extended: true }));
  app.use(TakeAssistantToken as any);
  app.use((req: any, _res, next) => {
    seenByOthers.push(req.headers.authorization);
    req.payload = payload;
    const login = /login=(\w+)/.exec(req.headers.cookie || "")?.[1];
    if (login) {
      req.user = {
        ...strip(users[login]),
        collection: "users",
        _strategy: "local-jwt",
      };
    } else if (req.headers.authorization === "api-clients API-Key k") {
      req.user = {
        id: "c1",
        collection: "api-clients",
        _strategy: "api-clients-key",
        roles: ["admin"],
        mcpAccess: "read",
      };
    } else if (req.headers.authorization === "users API-Key k") {
      req.user = {
        ...strip(users.ada),
        collection: "users",
        _strategy: "api-key",
      };
    }
    next();
  });
  const store = new SignInStore(
    () => db.collection,
    () => new Date(now),
  );
  for (const { path, method, handler } of McpEndpoints(
    "backoffice",
    { MCP_BACKOFFICE_ENABLED: "true" },
    () => store,
    readClient,
  )) {
    (app as any)[method](`/api${path}`, handler);
  }
  const http = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => http.once("listening", resolve));
  const url = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
  config.serverURL = url;
  return {
    url,
    stop: async () => {
      const closed = new Promise((resolve) => http.close(resolve));
      http.closeAllConnections();
      await closed;
    },
  };
};

beforeEach(async () => {
  now = Date.now();
  users = {
    ada: {
      id: "ada",
      email: "ada@example.com",
      roles: ["admin"],
      salt: "s",
      hash: "h",
    },
    eve: {
      id: "eve",
      email: "eve@example.com",
      roles: ["editor"],
      salt: "s2",
      hash: "h2",
    },
    bob: {
      id: "bob",
      email: "bob@example.com",
      roles: ["public"],
      salt: "s3",
      hash: "h3",
    },
  };
  assistants = new Map();
  db = memory();
  readClient = jest.fn(async () => CLIENT);
  seenByOthers = [];
  server = await start();
});
afterEach(() => server.stop());

const ask = (change: Record<string, string | undefined> = {}) => {
  const params = {
    client_id: CLIENT_ID,
    redirect_uri: REDIRECT,
    response_type: "code",
    code_challenge: CHALLENGE,
    code_challenge_method: "S256",
    state: "st&te",
    resource: `${server.url}/api/mcp`,
    ...change,
  };
  const query = new URLSearchParams(
    Object.entries(params).filter(([, v]) => v !== undefined) as string[][],
  );
  return fetch(`${server.url}/api/mcp/authorize?${query}`, {
    redirect: "manual",
  });
};
const requestId = async (change?: Record<string, string | undefined>) => {
  const response = await ask(change);
  expect(response.status).toBe(302);
  return response.headers.get("location").split("/connect-assistant/")[1];
};
const look = (id: string, headers: any = { Cookie: "login=ada" }) =>
  fetch(`${server.url}/api/mcp/sign-in/${id}`, { headers });
const decide = (id: string, body: object, headers: any = {}) =>
  fetch(`${server.url}/api/mcp/sign-in/${id}`, {
    method: "POST",
    headers: {
      Cookie: "login=ada",
      Origin: server.url,
      "Content-Type": "application/json",
      ...headers,
    },
    body: JSON.stringify(body),
  });
const form = (path: string, values: Record<string, string>) =>
  fetch(`${server.url}/api/mcp/${path}`, {
    method: "POST",
    body: new URLSearchParams(values),
  });
const codeFor = async (login = "ada", level = "read") => {
  const response = await decide(
    await requestId(),
    { allow: true, level },
    { Cookie: `login=${login}` },
  );
  expect(response.status).toBe(200);
  const { redirectTo } = await response.json();
  return new URL(redirectTo).searchParams.get("code");
};
const exchange = (code: string, change: Record<string, string> = {}) =>
  form("token", {
    grant_type: "authorization_code",
    code,
    client_id: CLIENT_ID,
    redirect_uri: REDIRECT,
    code_verifier: VERIFIER,
    resource: `${server.url}/api/mcp`,
    ...change,
  });
const connect = async (login?: string, level?: string) =>
  (await exchange(await codeFor(login, level))).json();
const renew = (refresh_token: string, client_id = CLIENT_ID) =>
  form("token", { grant_type: "refresh_token", refresh_token, client_id });
const tools = (authorization?: string, headers: any = {}) =>
  fetch(`${server.url}/api/mcp`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      ...(authorization ? { Authorization: authorization } : {}),
      ...headers,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/list",
      params: {},
    }),
  });
const works = async (token: string) => (await tools(`Bearer ${token}`)).status;

describe("How an assistant finds the sign-in", () => {
  it("is told by the refusal, and both descriptions fit together", async () => {
    const refused = await tools();
    expect(refused.status).toBe(401);
    const address = /resource_metadata="([^"]+)"/.exec(
      refused.headers.get("www-authenticate"),
    )[1];
    const resource = await (await fetch(address)).json();
    expect(resource.resource).toBe(`${server.url}/api/mcp`);
    expect(resource.authorization_servers).toEqual([server.url]);
    const issuer = await (
      await fetch(`${server.url}/.well-known/oauth-authorization-server`)
    ).json();
    expect(issuer).toMatchObject({
      issuer: server.url,
      token_endpoint: `${server.url}/api/mcp/token`,
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["none"],
      client_id_metadata_document_supported: true,
      authorization_response_iss_parameter_supported: true,
    });
  });

  it("doesn't let another page show the question", async () => {
    const page = await fetch(`${server.url}/admin/connect-assistant/x`);
    expect(page.headers.get("content-security-policy")).toContain(
      "frame-ancestors 'none'",
    );
  });
});

describe("Connecting an assistant", () => {
  it("works from the question to the tools, as the person", async () => {
    const id = await requestId();
    expect(await (await look(id)).json()).toEqual({
      name: "Helper",
      site: "assistant.example.com",
      returnsTo: "assistant.example.com",
      onThisComputer: false,
      levels: ["read", "content", "administration"],
      account: "ada@example.com",
    });
    const { redirectTo } = await (
      await decide(id, { allow: true, level: "administration" })
    ).json();
    const back = new URL(redirectTo);
    expect(`${back.origin}${back.pathname}`).toBe(REDIRECT);
    expect(back.searchParams.get("state")).toBe("st&te");
    expect(back.searchParams.get("iss")).toBe(server.url);
    const response = await exchange(back.searchParams.get("code"));
    expect(response.headers.get("cache-control")).toBe("no-store");
    const given = await response.json();
    expect(given).toMatchObject({
      token_type: "Bearer",
      expires_in: 3600,
      scope: "administration",
    });

    const client = new Client({ name: "test", version: "1" });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`${server.url}/api/mcp`), {
        requestInit: {
          headers: { Authorization: `Bearer ${given.access_token}` },
        },
      }),
    );
    const me: any = await client.callTool({ name: "who_am_i", arguments: {} });
    expect(JSON.parse(me.content[0].text)).toEqual({
      client: "Helper",
      person: "ada@example.com",
      roles: ["admin"],
      mcpAccess: "administration",
    });
    await client.close();
    // In the name of the person, not of nobody.
    expect(assistants.get("a1").by).toBe("ada");
  });

  it("stores no secret as it is", async () => {
    const given = await connect();
    const stored = JSON.stringify([
      Array.from(db.entries.values()),
      Array.from(assistants.values()),
    ]);
    expect(stored).not.toContain(given.access_token);
    expect(stored).not.toContain(given.refresh_token);
    expect(Object.keys(given.access_token).length).toBeGreaterThan(40);
  });

  it("tells the assistant when the person says no", async () => {
    const id = await requestId();
    const { redirectTo } = await (await decide(id, { allow: false })).json();
    const { searchParams } = new URL(redirectTo);
    expect(searchParams.get("error")).toBe("access_denied");
    expect(searchParams.get("code")).toBeNull();
    expect((await decide(id, { allow: true, level: "read" })).status).toBe(404);
  });

  it("offers administration only to who has it", async () => {
    const id = await requestId();
    const eve = { Cookie: "login=eve" };
    expect((await (await look(id, eve)).json()).levels).toEqual([
      "read",
      "content",
    ]);
    const body = { allow: true, level: "administration" };
    expect((await decide(id, body, eve)).status).toBe(400);
  });
});

describe("The question", () => {
  it.each([
    ["client_id", "http://assistant.example.com/client.json"],
    ["client_id", "https://127.0.0.1/client.json"],
    ["redirect_uri", "javascript:alert(1)"],
    ["redirect_uri", "http://assistant.example.com/callback"],
    ["redirect_uri", undefined],
    ["response_type", "token"],
    ["code_challenge_method", "plain"],
    ["code_challenge", undefined],
    ["resource", "https://other.example.com/api/mcp"],
  ])("isn't asked with a wrong %s (%s)", async (name, value) => {
    const response = await ask({ [name]: value });
    expect(response.status).toBe(400);
    expect(response.headers.get("location")).toBeNull();
    expect(db.entries.size).toBe(0);
  });

  it("makes no call to another server before somebody logged in", async () => {
    const id = await requestId();
    expect((await look(id, {})).status).toBe(401);
    expect(readClient).not.toHaveBeenCalled();
  });

  it("is only for people who may open the backoffice", async () => {
    const id = await requestId();
    for (const headers of [
      { Cookie: "login=bob" },
      { Authorization: "api-clients API-Key k" },
      { Authorization: "users API-Key k" },
    ]) {
      expect((await look(id, headers)).status).toBe(403);
      const answer = await decide(
        id,
        { allow: true, level: "read" },
        { Cookie: "", ...headers },
      );
      expect(answer.status).toBe(403);
    }
  });

  it("can't be answered by a page of another site", async () => {
    const id = await requestId();
    const yes = { allow: true, level: "read" };
    for (const headers of [
      { Origin: "https://evil.example" },
      { Origin: "null" },
      { "Content-Type": "text/plain" },
    ]) {
      expect((await decide(id, yes, headers)).status).toBe(403);
    }
  });

  it("can't be answered by an assistant", async () => {
    const { access_token } = await connect("ada", "administration");
    const answer = await decide(
      await requestId(),
      { allow: true, level: "administration" },
      { Cookie: "", Authorization: `Bearer ${access_token}` },
    );
    expect(answer.status).toBe(401);
  });

  it("refuses an address that the assistant doesn't have", async () => {
    const id = await requestId({
      redirect_uri: "https://evil.example/callback",
    });
    expect((await look(id)).status).toBe(422);
    const answer = await decide(id, { allow: true, level: "read" });
    expect(answer.status).toBe(422);
    expect(JSON.stringify(await answer.json())).not.toContain("redirectTo");
  });

  it("ends after a quarter of an hour", async () => {
    const id = await requestId();
    now += LIFETIME_MS.request + 1;
    expect((await look(id)).status).toBe(404);
  });
});

describe("The code", () => {
  it.each([
    ["code_verifier", "w".repeat(50)],
    ["code_verifier", ""],
    ["client_id", "https://evil.example/client.json"],
    ["redirect_uri", "http://127.0.0.1:1/callback"],
  ])("is worth nothing with a wrong %s (%s)", async (name, value) => {
    const code = await codeFor();
    const wrong = await exchange(code, { [name]: value });
    expect([wrong.status, (await wrong.json()).error]).toEqual([
      400,
      "invalid_grant",
    ]);
    expect((await exchange(code)).status).toBe(400);
    expect(assistants.size).toBe(0);
  });

  it("disconnects the assistant when somebody uses it again", async () => {
    const code = await codeFor();
    const { access_token } = await (await exchange(code)).json();
    expect(await works(access_token)).toBe(200);
    now += LIFETIME_MS.code + 1;
    expect((await exchange(code)).status).toBe(400);
    expect(await works(access_token)).toBe(401);
  });

  it("works once when two come at the same moment", async () => {
    const code = await codeFor();
    const answers = await Promise.all([exchange(code), exchange(code)]);
    expect(answers.map(({ status }) => status).sort()).toEqual([200, 400]);
  });

  it("ends after a minute", async () => {
    const code = await codeFor();
    now += LIFETIME_MS.code + 1;
    expect((await exchange(code)).status).toBe(400);
  });

  it("isn't accepted for another server or as JSON", async () => {
    const other = await exchange(await codeFor(), {
      resource: "https://other.example.com/api/mcp",
    });
    expect((await other.json()).error).toBe("invalid_target");
    const json = await fetch(`${server.url}/api/mcp/token`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    expect(json.status).toBe(400);
  });
});

describe("The tokens", () => {
  it("end after an hour, and are renewed with a new pair", async () => {
    const first = await connect();
    now += LIFETIME_MS.access + 1;
    const refused = await tools(`Bearer ${first.access_token}`);
    expect(refused.status).toBe(401);
    expect(refused.headers.get("www-authenticate")).toContain("invalid_token");
    const second = await (await renew(first.refresh_token)).json();
    expect(second.refresh_token).not.toBe(first.refresh_token);
    expect(await works(second.access_token)).toBe(200);
  });

  it("are all lost when an old renewal is used again later", async () => {
    const first = await connect();
    const second = await (await renew(first.refresh_token)).json();
    // At once it is a client that tries again: refused, but not a theft.
    expect((await renew(first.refresh_token)).status).toBe(400);
    expect(await works(second.access_token)).toBe(200);
    const clock = jest.spyOn(Date, "now").mockReturnValue(now + 60_000);
    expect((await renew(first.refresh_token)).status).toBe(400);
    clock.mockRestore();
    expect(await works(second.access_token)).toBe(401);
    expect((await renew(second.refresh_token)).status).toBe(400);
    expect(assistants.size).toBe(0);
  });

  it("can't be renewed by another assistant, nor used in the place of each other", async () => {
    const { access_token, refresh_token } = await connect();
    expect((await renew(refresh_token, "https://evil.example/c")).status).toBe(
      400,
    );
    expect((await renew(access_token)).status).toBe(400);
    expect(await works(refresh_token)).toBe(401);
    // The wrong tries changed nothing.
    expect((await renew(refresh_token)).status).toBe(200);
  });

  it("never reach the other sign-ins of Mzinga", async () => {
    const { access_token } = await connect();
    seenByOthers.length = 0;
    await tools(`Bearer ${access_token}`);
    await tools(`bearer ${access_token}`);
    expect(seenByOthers).toEqual([undefined, undefined]);
    await tools("Bearer something-else");
    expect(seenByOthers[2]).toBe("Bearer something-else");
  });

  it("aren't replaced by a login or a key that comes with a wrong one", async () => {
    const res = await tools("Bearer mzmcp_wrong", { Cookie: "login=ada" });
    expect(res.status).toBe(401);
    expect((await tools(undefined, { Cookie: "login=ada" })).status).toBe(401);
    expect((await tools("api-clients API-Key k")).status).toBe(200);
  });

  it("end when the assistant says goodbye", async () => {
    const { access_token, refresh_token } = await connect();
    const other = "https://evil.example/c";
    await form("revoke", { token: refresh_token, client_id: other });
    expect(await works(access_token)).toBe(200);
    await form("revoke", { token: refresh_token, client_id: CLIENT_ID });
    expect(await works(access_token)).toBe(401);
  });
});

describe("What happens to the person counts at once", () => {
  it.each([
    ["disconnected it", () => assistants.clear()],
    ["is deleted", () => delete users.ada],
    [
      "may not open the backoffice any more",
      () => (users.ada.roles = ["public"]),
    ],
    [
      "has a new password",
      () => Object.assign(users.ada, { salt: "n", hash: "n" }),
    ],
  ])("when the person %s", async (_what, change) => {
    const { access_token, refresh_token } = await connect();
    expect(await works(access_token)).toBe(200);
    change();
    expect(await works(access_token)).toBe(401);
    expect((await renew(refresh_token)).status).toBe(400);
  });

  it("when the account expires, and goes on when it is extended", async () => {
    const { access_token, refresh_token } = await connect();
    users.ada.accountExpiresAt = new Date(Date.now() - 1000).toISOString();
    expect(await works(access_token)).toBe(401);
    expect((await renew(refresh_token)).status).toBe(400);
    users.ada.accountExpiresAt = new Date(Date.now() + 60_000).toISOString();
    expect(await works(access_token)).toBe(200);
    expect((await renew(refresh_token)).status).toBe(200);
  });

  it("when the person isn't an admin any more", async () => {
    const { access_token } = await connect("ada", "administration");
    const names = async () => {
      const body = await (await tools(`Bearer ${access_token}`)).text();
      return Array.from(body.matchAll(/"name":"(\w+)"/g), ([, name]) => name);
    };
    expect(await names()).toContain("apply_role_change");
    users.ada.roles = ["editor"];
    const left = await names();
    expect(left).toContain("who_am_i");
    expect(left.filter((name) => /role|change/.test(name))).toEqual([]);
  });

  it("when the password changes between the answer and the code", async () => {
    const code = await codeFor();
    users.ada.salt = "new";
    expect((await exchange(code)).status).toBe(400);
  });
});

describe("Connected assistants", () => {
  const access = McpAssistants.access as any;
  it("shows people their own, admins all, and API clients none", () => {
    const of = (user: any) => access.read({ req: { user } });
    expect(of({ id: "ada", collection: "users", roles: ["admin"] })).toBe(true);
    expect(of({ id: "eve", collection: "users", roles: ["editor"] })).toEqual({
      user: { equals: "eve" },
    });
    expect(of({ id: "eve", collection: "api-clients", roles: [] })).toBe(false);
    expect(of(null)).toBe(false);
  });
  it("lets nobody make or change one", () => {
    const req = { user: { id: "ada", collection: "users", roles: ["admin"] } };
    expect(access.create({ req })).toBe(false);
    expect(access.update({ req })).toBe(false);
  });
});

describe("The address that describes an assistant", () => {
  it.each([
    "https://a.example.com",
    "https://a.example.com/",
    "https://a.example.com:8443/c",
    "https://user@a.example.com/c",
    "https://a.example.com/c#x",
    "https://a.example.com/x/../c",
    "https://10.0.0.1/c",
    "https://[::1]/c",
    "https://localhost/c",
    "http://a.example.com/c",
    "file:///etc/passwd",
    `https://a.example.com/${"x".repeat(3000)}`,
    ["https://a.example.com/c"],
  ])("can't be %s", (value) => expect(IsClientId(value)).toBe(false));

  it.each([
    "127.0.0.1",
    "10.1.2.3",
    "172.20.0.1",
    "192.168.1.1",
    "169.254.169.254",
    "100.100.0.1",
    "0.0.0.0",
    "::1",
    "::",
    "::ffff:10.0.0.1",
    "64:ff9b::a00:1",
    "fd00::1",
    "fe80::1",
    "2002:a00:1::1",
    "2001:db8::1",
    "no address",
  ])("can't lead to %s", (address) =>
    expect(IsPublicAddress(address)).toBe(false),
  );
  it("can lead to public addresses", () => {
    expect(IsPublicAddress("93.184.215.14")).toBe(true);
    expect(IsPublicAddress("2606:4700::1111")).toBe(true);
  });

  it("is refused when only one of its addresses is internal", (done) => {
    const resolve: any = (_name: string, _options: any, callback: any) =>
      callback(null, [
        { address: "93.184.215.14", family: 4 },
        { address: "10.0.0.1", family: 4 },
      ]);
    PublicLookup(resolve)("a.example.com", { all: true }, (error) => {
      expect(error?.message).toBe("Not a public address");
      done();
    });
  });

  it.each([
    ["another client_id", { client_id: "https://evil.example/c" }],
    ["no name", { client_name: " \u202e " }],
    ["no address to go back to", { redirect_uris: ["custom:/x"] }],
    ["a secret of its own", { token_endpoint_auth_method: "private_key_jwt" }],
  ])("is refused with %s", async (_what, change) => {
    await expect(
      ReadAssistantClient(CLIENT_ID, async () => ({ ...CLIENT, ...change })),
    ).rejects.toThrow("isn't valid");
  });

  it("cleans the name that the assistant gives itself", async () => {
    const { name } = await ReadAssistantClient(CLIENT_ID, async () => ({
      ...CLIENT,
      client_name: `He\u202elper\n${"x".repeat(200)}`,
    }));
    expect(name.startsWith("Helper")).toBe(true);
    expect(name.length).toBe(80);
  });

  it("leaves only the port of a local program free", () => {
    const client = {
      clientId: CLIENT_ID,
      name: "x",
      redirectUris: CLIENT.redirect_uris,
    };
    const allowed = (uri: string) =>
      IsRedirectUri(uri) && IsAllowedRedirect(client, uri);
    expect(allowed("http://127.0.0.1:51234/callback")).toBe(true);
    expect(allowed("http://localhost:51234/callback")).toBe(false);
    expect(allowed("http://127.0.0.1:51234/other")).toBe(false);
    expect(allowed("https://assistant.example.com:444/callback")).toBe(false);
    expect(allowed("https://assistant.example.com/callback?x=1")).toBe(false);
    expect(allowed("http://127.0.0.1.evil.example/callback")).toBe(false);
  });
});
