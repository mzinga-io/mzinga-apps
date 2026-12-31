import {
  ReadAnswersOf,
  SetupGuideOf,
} from "../../../src/pipelines/setup/SetupGuides";
import {
  SetupTestDeps,
  TestSetup,
} from "../../../src/pipelines/setup/SetupTest";

/**
 * Stand-ins for the systems, which answer as their documentation says. The
 * errors of HubSpot, Salesforce (`invalid_client_id`) and Microsoft (90002)
 * for made-up credentials are the real ones, seen on 2026-12-31.
 */
type Seen = { url: URL; method: string; form: URLSearchParams; auth: string };
type Reply = [status: number, body: unknown];

const SECRET = "TOPSECRETVALUE";
const ID = "00000000-0000-0000-0000-00000000000a";
const { fetch: realFetch } = SetupTestDeps;
let seen: Seen[];

const standIn = (reply: (request: Seen) => Reply) => {
  seen = [];
  SetupTestDeps.fetch = (async (address: string, init: any) => {
    const request = {
      url: new URL(address),
      method: init.method,
      form: new URLSearchParams(init.body ?? ""),
      auth: init.headers.Authorization ?? "",
    };
    seen.push(request);
    const [status, body] = reply(request);
    return new Response(
      typeof body === "string" ? body : JSON.stringify(body),
      { status },
    );
  }) as any;
};
afterEach(() => {
  SetupTestDeps.fetch = realFetch;
});

const connect = async (
  guide: string,
  given: Record<string, string>,
): Promise<any> => {
  const { answers, problems } = ReadAnswersOf(SetupGuideOf(guide)!, given, {
    complete: true,
  });
  expect(problems).toEqual([]);
  const result = await TestSetup(guide, answers);
  expect(result.message).not.toMatch(/TOPSECRET|undefined|<html/);
  // Nothing is ever changed: a POST only asks for a token.
  for (const { method, url } of seen) {
    expect(method === "GET" || /token(\.do)?$/.test(url.pathname)).toBe(true);
  }
  return result;
};
const isForm = ({ form }: Seen) =>
  form.get("grant_type") === "client_credentials" &&
  Boolean(form.get("client_id"));

describe("HubSpot", () => {
  const answers = { use: "deals", access: "write", token: `pat-eu1-${SECRET}` };
  const hubspot =
    (scopes: string[]) =>
    ({ url, auth }: Seen): Reply => {
      if (auth !== `Bearer ${answers.token}`) {
        return [
          401,
          {
            status: "error",
            message: "Authentication credentials not found.",
            category: "INVALID_AUTHENTICATION",
          },
        ];
      }
      const type = /^\/crm\/objects\/2026-09\/(\w+)$/.exec(url.pathname)?.[1];
      return !type
        ? [404, "<html></html>"]
        : scopes.includes(type)
          ? [200, { results: [] }]
          : [403, { status: "error", category: "MISSING_SCOPES" }];
    };

  it("reads each kind of record that the pipelines use, and no other", async () => {
    standIn(hubspot(["contacts", "companies", "deals"]));
    const result = await connect("hubspot", answers);
    expect(result).toMatchObject({ ok: true });
    expect(result.message).toMatch(/can't see if the key may write/);
    expect(seen.map(({ url }) => url.pathname.split("/").pop())).toEqual([
      "contacts",
      "companies",
      "deals",
    ]);
    expect(
      (await connect("hubspot", { ...answers, access: "read" })).message,
    ).not.toMatch(/write/);
  });

  it("says what is wrong", async () => {
    standIn(hubspot(["contacts", "companies"]));
    const missing = await connect("hubspot", answers);
    expect(missing).toMatchObject({ ok: false, box: "token" });
    expect(missing.message).toMatch(
      /`crm\.objects\.deals\.read` and `crm\.objects\.deals\.write`/,
    );
    const tickets = await connect("hubspot", { ...answers, use: "tickets" });
    expect(tickets.message).toMatch(/add `tickets` and save/);
    const other = await connect("hubspot", {
      ...answers,
      token: `pat-eu1-other-${SECRET}`,
    });
    expect(other).toMatchObject({ ok: false, box: "token" });
    expect(other.message).toMatch(/refused the key/);
    standIn(() => [429, { status: "error", category: "RATE_LIMITS" }]);
    expect((await connect("hubspot", answers)).message).toMatch(
      /too many requests/,
    );
  });
});

describe("Salesforce", () => {
  const answers = {
    site: "https://example.lightning.force.com/lightning/page/home",
    client: "3MVG9.example_KEY_0123456789",
    secret: SECRET,
  };
  const salesforce =
    (signIn: Reply | null, query: Reply = [200, { records: [{}] }]) =>
    (request: Seen): Reply => {
      expect(request.url.origin).toBe("https://example.my.salesforce.com");
      if (request.url.pathname === "/services/oauth2/token") {
        // Salesforce refuses a scope with this grant.
        expect(isForm(request) && !request.form.has("scope")).toBe(true);
        return signIn ?? [200, { access_token: "T", token_type: "Bearer" }];
      }
      expect(request.auth).toBe("Bearer T");
      expect(request.url.searchParams.get("q")).toMatch(/^SELECT /);
      return query;
    };

  it("signs in on My Domain and reads", async () => {
    standIn(salesforce(null));
    expect(await connect("salesforce", answers)).toMatchObject({ ok: true });
    expect(seen).toHaveLength(2);
  });

  it("says what is wrong", async () => {
    for (const [reply, box, text] of [
      [{ error: "invalid_client_id" }, "client", /consumer key/],
      [{ error: "invalid_client" }, "secret", /consumer secret/],
      [{ error: "invalid_grant" }, undefined, /Run As/],
      [{ error: "unsupported_grant_type" }, "site", /Client Credentials/],
      [{ error: "toString" }, undefined, /didn't expect \(400\)/],
    ] as const) {
      standIn(salesforce([400, reply]));
      const result = await connect("salesforce", answers);
      expect([result.ok, result.box]).toEqual([false, box]);
      expect(result.message).toMatch(text);
    }
    for (const status of [302, 404]) {
      standIn(salesforce([status, "<html></html>"]));
      expect(await connect("salesforce", answers)).toMatchObject({
        ok: false,
        box: "site",
      });
    }
    for (const [status, errorCode, text] of [
      [403, "API_DISABLED_FOR_ORG", /API Enabled/],
      [401, "INVALID_SESSION_ID", /scope/],
      [403, "REQUEST_LIMIT_EXCEEDED", /too many requests/],
      [500, "UNKNOWN_EXCEPTION", /didn't expect/],
    ] as const) {
      standIn(salesforce(null, [status, [{ errorCode, message: SECRET }]]));
      const result = await connect("salesforce", answers);
      expect(result.ok).toBe(false);
      expect(result.message).toMatch(text);
    }
  });
});

describe("Dynamics 365", () => {
  const answers = {
    environment: "https://example.crm4.dynamics.com/main.aspx?appid=1",
    table: "accounts",
    client: ID,
    tenant: ID,
    secret: SECRET,
  };
  const refusal = (code: string) => ({ error: { code, message: SECRET } });
  const dynamics =
    (
      signIn: Reply | null,
      who: Reply = [200, { UserId: ID }],
      rows: Reply = [200, { value: [] }],
    ) =>
    (request: Seen): Reply => {
      if (request.url.hostname === "login.microsoftonline.com") {
        expect(isForm(request)).toBe(true);
        expect(request.form.get("scope")).toBe(
          "https://example.crm4.dynamics.com/.default",
        );
        return signIn ?? [200, { access_token: "T" }];
      }
      expect(request.url.origin).toBe("https://example.crm4.dynamics.com");
      expect(request.auth).toBe("Bearer T");
      return request.url.pathname.endsWith("/WhoAmI") ? who : rows;
    };

  it("signs in, and reads the table when there is one", async () => {
    standIn(dynamics(null));
    expect((await connect("dynamics", answers)).message).toMatch(/accounts/);
    expect(seen).toHaveLength(3);
    seen = [];
    const { table, ...without } = answers;
    expect(table).toBeTruthy();
    expect(await connect("dynamics", without)).toMatchObject({
      ok: true,
      message: expect.stringMatching(/Without a table/),
    });
    expect(seen).toHaveLength(2);
  });

  it("says what is wrong", async () => {
    for (const [code, box] of [
      ["500011", "environment"],
      ["7000215", "secret"],
      ["7000222", "secret"],
      ["700016", "client"],
      ["90002", "tenant"],
    ]) {
      standIn(
        dynamics([400, { error_description: `AADSTS${code}: ${SECRET}` }]),
      );
      expect(await connect("dynamics", answers)).toMatchObject({
        ok: false,
        box,
      });
    }
    const ok: Reply = [200, { UserId: ID }];
    for (const [who, rows, box, text] of [
      [[403, refusal("0x80072560")], ok, undefined, /Application users/],
      [[401, ""], ok, undefined, /Application users/],
      [[404, ""], ok, "environment", /no Dynamics/],
      [ok, [403, refusal("0x80040220")], undefined, /may not read the table/],
      [ok, [404, refusal("0x8006088a")], "table", /plural/],
      [ok, [429, refusal("0x80072322")], undefined, /too many requests/],
    ] as [Reply, Reply, string | undefined, RegExp][]) {
      standIn(dynamics(null, who, rows));
      const result = await connect("dynamics", answers);
      expect([result.ok, result.box]).toEqual([false, box]);
      expect(result.message).toMatch(text);
    }
  });
});

describe("ServiceNow", () => {
  const instance = "https://example.service-now.com/now/nav/ui/home";
  const user = { instance, account: "mzinga.integration", password: SECRET };
  const app = { instance, client: "0123456789abcdef", secret: SECRET };
  const wrong = { error: { message: "x", detail: SECRET }, status: "failure" };

  it("reads a record with a user", async () => {
    standIn(({ auth, url }) => {
      expect(auth).toBe(
        `Basic ${Buffer.from(`mzinga.integration:${SECRET}`).toString("base64")}`,
      );
      expect(url.pathname).toBe("/api/now/table/incident");
      expect(url.searchParams.get("sysparm_limit")).toBe("1");
      return [200, { result: [{ sys_id: "1" }] }];
    });
    expect(await connect("servicenow", user)).toMatchObject({ ok: true });
    // Without a role, ServiceNow leaves records out and says nothing.
    standIn(() => [200, { result: [] }]);
    expect(await connect("servicenow", user)).toMatchObject({
      ok: true,
      message: expect.stringMatching(/sees no record.*role/),
    });
  });

  it("says what is wrong", async () => {
    for (const [reply, box, text] of [
      [[401, wrong], "password", /Password needs reset/],
      [[403, wrong], undefined, /role/],
      [[400, wrong], "table", /doesn't find the table/],
      [[404, "<html></html>"], "instance", /no ServiceNow/],
      [[302, ""], "instance", /no ServiceNow/],
      [[200, "<html>hibernating</html>"], "instance", /sleeps/],
      [[429, wrong], undefined, /too many requests/],
      [[500, wrong], undefined, /didn't expect/],
    ] as [Reply, string | undefined, RegExp][]) {
      standIn(() => reply);
      const result = await connect("servicenow", user);
      expect([result.ok, result.box]).toEqual([false, box]);
      expect(result.message).toMatch(text);
    }
  });

  it("signs in as an application", async () => {
    const withApp = (signIn: Reply, read: Reply) =>
      standIn((request) => {
        if (request.url.pathname === "/oauth_token.do") {
          expect(isForm(request)).toBe(true);
          return signIn;
        }
        expect(request.auth).toBe("Bearer T");
        expect(request.url.pathname).toBe("/api/now/table/cmdb_ci");
        return read;
      });
    const good: Reply = [200, { access_token: "T" }];
    const given = { ...app, table: "cmdb_ci" };
    withApp(good, [200, { result: [{}] }]);
    expect(await connect("servicenow-app", given)).toMatchObject({ ok: true });
    for (const [signIn, read, box, text] of [
      [[401, { error: "access_denied" }], good, "secret", /OAuth Application/],
      [[401, { error: "server_error" }], good, "secret", /grant_type\.enabled/],
      [[200, "<html></html>"], good, "instance", /sleeps/],
      [[404, ""], good, "instance", /no ServiceNow/],
      [[429, ""], good, undefined, /too many requests/],
      [good, [401, wrong], undefined, /not its user/],
    ] as [Reply, Reply, string | undefined, RegExp][]) {
      withApp(signIn, read);
      const result = await connect("servicenow-app", given);
      expect([result.ok, result.box]).toEqual([false, box]);
      expect(result.message).toMatch(text);
    }
  });
});

describe("What people paste", () => {
  const read = (guide: string, box: string, value: string) =>
    SetupGuideOf(guide)!
      .boxes.find(({ name }) => name === box)!
      .read(value);

  it("becomes the address of the API, only on the servers of the system", () => {
    for (const [guide, box, value, address] of [
      ["salesforce", "site", "example", "example.my.salesforce.com"],
      [
        "salesforce",
        "site",
        "https://example.my.salesforce-setup.com/lightning/setup/SetupOneHome/home",
        "example.my.salesforce.com",
      ],
      [
        "salesforce",
        "site",
        "https://example--test.sandbox.lightning.force.com/x",
        "example--test.sandbox.my.salesforce.com",
      ],
      [
        "dynamics",
        "environment",
        "https://example.api.crm4.dynamics.com/api/data/v9.2/",
        "example.crm4.dynamics.com",
      ],
      [
        "dynamics",
        "environment",
        "example.crm.dynamics.com",
        "example.crm.dynamics.com",
      ],
      ["servicenow", "instance", "example", "example.service-now.com"],
    ] as const) {
      expect(read(guide, box, value)).toEqual({ value: `https://${address}` });
    }
    for (const [guide, box, value] of [
      ["salesforce", "site", "https://login.salesforce.com"],
      ["salesforce", "site", "https://my.salesforce.com.example.org"],
      ["salesforce", "site", "https://example.my.salesforce.com.example.org"],
      ["dynamics", "environment", "https://make.powerapps.com"],
      ["dynamics", "environment", "https://x.crm4.dynamics.com.example.org"],
      ["dynamics", "environment", "https://10.0.0.1"],
      ["servicenow", "instance", "https://support.servicenow.com/kb"],
      ["servicenow", "instance", "https://support.service-now.com"],
      ["servicenow", "instance", "https://example.org/x.service-now.com"],
      ["servicenow", "table", "../../x"],
      ["dynamics", "table", "Accounts List"],
      ["servicenow", "account", "a:b"],
      ["salesforce", "client", "two words"],
      ["hubspot", "token", ID],
      ["hubspot", "token", "pat-eu1-*****-****"],
    ]) {
      expect([value, read(guide, box, value)]).toEqual([
        value,
        { problem: expect.any(String) },
      ]);
    }
  });

  it("gives the administrator the scopes that the answers need", () => {
    const text = (use: string, access: string) =>
      SetupGuideOf("hubspot")!.adminText!({ use, access }, "https://x.example");
    expect(text("tickets", "read")).toMatch(/companies\.read, tickets\./);
    expect(text("tickets", "read")).not.toMatch(/write|deals/);
    expect(text("deals", "write")).toMatch(/crm\.objects\.deals\.write/);
  });
});
