import PipelineCredentials, {
  RefuseWhenUsed,
  RemoveCredentialSecrets,
  StoreCredentialSecrets,
  TakeCredentialSecrets,
} from "../../../src/collections/PipelineCredentials";
import { CheckCredentials } from "../../../src/collections/Pipelines";
import {
  AllowedServers,
  CREDENTIAL_TYPES,
  CredentialMismatch,
  IsHostAllowed,
  IsInternalServer,
  SecretName,
  TakeSecrets,
  ValidateBootstrapServers,
  ValidateHosts,
  ValidateSendName,
  ValidateTokenPath,
} from "../../../src/pipelines/CredentialModel";
import {
  CredentialStore,
  CredentialStoreDeps,
  EncodeForKestra,
} from "../../../src/pipelines/CredentialStore";
import { ConfigUtils } from "../../../src/utils/ConfigUtils";

const basic = {
  name: "crm",
  type: "basic" as const,
  hosts: ["api.example.com"],
  username: "svc",
};
const stored = { ...basic, id: "c1", storedSecrets: ["password"] };
const login = {
  name: "erp-login",
  type: "login" as const,
  hosts: ["api.example.com"],
  loginUrl: "https://api.example.com/session",
};

describe("pipeline credentials", () => {
  const calls: { path: string; body: any }[] = [];
  let statuses: number[] = [];

  beforeEach(() => {
    calls.length = 0;
    statuses = [];
    CredentialStoreDeps.env = () => ({
      KUBERNETES_SERVICE_HOST: "10.0.0.1",
      MZINGA_KESTRA_CREDENTIALS_SECRET: "kestra-credentials",
      MZINGA_KESTRA_DEPLOYMENT: "kestra",
    });
    CredentialStoreDeps.files = {
      readFileSync: () => "tenant-a",
      existsSync: () => true,
    } as any;
    CredentialStoreDeps.patch = async (_, path, body) => {
      calls.push({ path, body: JSON.parse(body) });
      return { status: statuses.shift() ?? 200, body: "secret-in-answer" };
    };
  });
  afterEach(() => {
    CredentialStoreDeps.env = () => process.env;
    delete CredentialStoreDeps.files;
    delete CredentialStoreDeps.patch;
  });

  describe("secret values", () => {
    it("are taken out of the document", () => {
      const taken = TakeSecrets({ ...basic, password: "p4ss" });
      expect(taken.problems).toEqual([]);
      expect(taken.changes).toEqual({ PASSWORD_CRM: "p4ss" });
      expect(taken.data).toEqual({
        ...basic,
        storedSecrets: ["password"],
        missingSecrets: [],
        secretLater: false,
        secretHeaders: [],
        loginFields: [],
      });
    });

    it("are required for a new credential", () => {
      expect(TakeSecrets(basic).problems).toEqual([
        { field: "password", message: "This field is required." },
      ]);
    });

    it("can be entered later, when somebody says so", () => {
      const { data, changes, problems } = TakeSecrets({
        ...basic,
        secretLater: true,
      });
      expect({ changes, problems }).toEqual({ changes: {}, problems: [] });
      expect(data).toMatchObject({
        storedSecrets: [],
        missingSecrets: ["password"],
        secretLater: true,
      });
      const waiting: any = { ...data, id: "c1" };
      // Other changes, also of the server: there is nothing to send again.
      expect(
        TakeSecrets({ hosts: ["other.example.com"] }, waiting),
      ).toMatchObject({
        problems: [],
        data: { missingSecrets: ["password"], secretLater: true },
      });
      expect(TakeSecrets({ password: "p4ss" }, waiting)).toMatchObject({
        problems: [],
        changes: { PASSWORD_CRM: "p4ss" },
        data: {
          storedSecrets: ["password"],
          missingSecrets: [],
          secretLater: false,
        },
      });
    });

    it("say which entries of a list are missing", () => {
      const { data, problems } = TakeSecrets({
        ...login,
        secretLater: true,
        loginFields: [{ name: "username", value: "svc" }, { name: "password" }],
      });
      expect(problems).toEqual([]);
      expect(data).toMatchObject({
        storedSecrets: ["loginFields.username"],
        missingSecrets: ["loginFields.password"],
      });
    });

    it("can't be put off again once they are there", () => {
      const change = { secretLater: true, hosts: ["other.example.com"] };
      expect(TakeSecrets(change, stored).problems).toEqual([
        { field: "password", message: expect.stringContaining("again") },
      ]);
      const headers: any = {
        name: "h",
        type: "headers",
        secretHeaders: [{ name: "X-A" }],
        storedSecrets: ["secretHeaders.X-A"],
      };
      expect(
        TakeSecrets(
          {
            secretLater: true,
            secretHeaders: [{ name: "X-A" }, { name: "X-B" }],
          },
          headers,
        ).problems,
      ).toHaveLength(1);
    });

    it("can't be said to be there or missing by who saves", () => {
      expect(
        TakeSecrets({ ...basic, password: "x", missingSecrets: ["y"] }).data
          .missingSecrets,
      ).toEqual([]);
      expect(
        TakeSecrets({ ...basic, storedSecrets: ["password"] }).problems,
      ).toHaveLength(1);
    });

    it("stay when they are left out later", () => {
      const taken = TakeSecrets({ description: "x" }, stored);
      expect(taken).toMatchObject({ problems: [], changes: {} });
      expect(taken.data.storedSecrets).toEqual(["password"]);
    });

    it.each([
      ["a new server", { hosts: ["api.example.com", "evil.example.org"] }, 1],
      ["one server less", { hosts: [] }, 0],
      ["a new user name", { username: "other" }, 0],
    ])("%s: entered again or not", (_, change, problems) => {
      expect(TakeSecrets(change, stored).problems).toHaveLength(problems);
      expect(
        TakeSecrets({ ...change, password: "new" }, stored).problems,
      ).toEqual([]);
    });

    it.each(["loginUrl", "tokenUrl"])("a new %s asks for them again", (url) => {
      const type = url === "loginUrl" ? "login" : "oauth2";
      const list = type === "login" ? [{ name: "password" }] : [];
      const existing: any = {
        name: "x",
        type,
        [url]: "https://a.example.com",
        loginFields: list,
        storedSecrets: [
          type === "login" ? "loginFields.password" : "clientSecret",
        ],
      };
      expect(
        TakeSecrets({ [url]: "https://b.example.com" }, existing).problems,
      ).toHaveLength(1);
      expect(TakeSecrets({ [url]: existing[url] }, existing).problems).toEqual(
        [],
      );
    });

    it("follow the entries of a list", () => {
      const first = TakeSecrets({
        ...login,
        loginFields: [
          { name: "username", value: "svc" },
          { name: "password", value: "p4ss" },
        ],
      });
      expect(first.problems).toEqual([]);
      expect(Object.values(first.changes)).toEqual(["svc", "p4ss"]);
      expect(JSON.stringify(first.data)).not.toMatch(/svc|p4ss/);
      const existing: any = { ...first.data, id: "c2" };
      // Not sent at all: unchanged.
      expect(TakeSecrets({}, existing)).toMatchObject({
        problems: [],
        changes: {},
      });
      const second = TakeSecrets(
        { loginFields: [{ name: "username" }, { name: "code", value: "1" }] },
        existing,
      );
      expect(second.problems).toEqual([]);
      expect(second.changes).toEqual({
        [SecretName("erp-login", "loginFields", "code")]: "1",
        [SecretName("erp-login", "loginFields", "password")]: null,
      });
    });

    it("refuse a header twice, whatever its case", () => {
      const { problems } = TakeSecrets({
        name: "h",
        type: "headers",
        secretHeaders: [
          { name: "X-Key", value: "a" },
          { name: "x-key", value: "b" },
        ],
      });
      expect(problems).toHaveLength(1);
    });

    it.each(["{{ secret('OTHER') }}", "a\nb", "x".repeat(9000)])(
      "refuse %#",
      (password) =>
        expect(TakeSecrets({ ...basic, password }).problems).toHaveLength(1),
    );

    it("are optional where the connection works without", () => {
      const kafka = { name: "k", type: "kafka" };
      expect(TakeSecrets(kafka).problems).toHaveLength(1);
      expect(
        TakeSecrets({ ...kafka, securityProtocol: "SSL" }).problems,
      ).toEqual([]);
      const mail: any = {
        name: "m",
        type: "smtp",
        storedSecrets: ["password"],
      };
      expect(TakeSecrets({ password: null }, mail).changes).toEqual({
        PASSWORD_M: null,
      });
    });

    it("never share a name in the Secret", () => {
      const names = [
        SecretName("a", "loginFields", "b"),
        SecretName("a-62", "loginFields", "b"),
        SecretName("a", "loginFields", "B"),
        SecretName("a", "secretHeaders", "b"),
        SecretName("a", "password"),
      ];
      expect(new Set(names).size).toBe(names.length);
      names.forEach((name) => expect(name).toMatch(/^[A-Z0-9_]+$/));
    });
  });

  describe("servers", () => {
    it.each([
      ["localhost", true],
      ["mzinga-rabbitmq", true],
      ["mq.tenant.svc.cluster.local", true],
      ["127.0.0.1", true],
      ["127.1", true],
      ["2130706433", true],
      ["0x7f000001", true],
      ["010.0.0.5", true],
      ["10.0.0.5:9092", true],
      ["169.254.169.254", true],
      ["172.20.0.1", true],
      ["192.168.1.1", true],
      ["100.64.0.1", true],
      ["172.32.0.1", false],
      ["8.8.8.8", false],
      ["mq.example.com:5671", false],
    ])("knows an internal one: %s", (server, internal) => {
      expect(IsInternalServer(server)).toBe(internal);
    });

    it("are internal only when an admin wants it", () => {
      const bus = {
        name: "bus",
        type: "amqp",
        host: "mzinga-rabbitmq",
        port: 5672,
        username: "u",
        password: "p",
      };
      const save = (data: any, role: string, originalDoc?: any) =>
        TakeCredentialSecrets({
          data: { ...data },
          originalDoc,
          operation: originalDoc ? "update" : "create",
          req: { user: { roles: [role] }, context: {} },
        } as any);
      expect(() => save(bus, "pipelines-admin")).toThrow("host");
      expect(() => save(bus, "admin")).not.toThrow();
      // Somebody else may change the rest of it.
      const saved = {
        ...bus,
        id: "c1",
        password: undefined as unknown,
        storedSecrets: ["password"],
      };
      expect(() =>
        save({ port: 5673, password: "p" }, "pipelines-admin", saved),
      ).not.toThrow();
      expect(() =>
        save({ host: "10.0.0.5", password: "p" }, "pipelines-admin", saved),
      ).toThrow("host");
    });

    it("follow the tenant's list of allowed servers", () => {
      const validate = (name: string, type: string, value: unknown) =>
        (PipelineCredentials.fields as any[])
          .flatMap((f) => [f, ...(f.fields || [])])
          .find((f) => f.name === name)
          .validate(value, { siblingData: { type } });
      const before = process.env.HOOKS_ALLOWED_URL_PATTERNS;
      process.env.HOOKS_ALLOWED_URL_PATTERNS = "*.example.com";
      try {
        expect(validate("hosts", "bearer", ["*.example.com"])).toBe(true);
        expect(validate("host", "smtp", "smtp.example.com")).toBe(true);
        for (const [name, type, value] of [
          ["hosts", "bearer", ["api.example.com", "other.example"]],
          ["hosts", "bearer", ["*.other.example"]],
          ["host", "smtp", "smtp.other.example"],
          ["bootstrapServers", "kafka", ["k.other.example:9092"]],
        ] as const) {
          expect(validate(name, type, value)).toContain("not allowed");
        }
      } finally {
        if (before === undefined) {
          delete process.env.HOOKS_ALLOWED_URL_PATTERNS;
        } else {
          process.env.HOOKS_ALLOWED_URL_PATTERNS = before;
        }
      }
    });

    it.each([
      [["api.example.com"], true],
      [["*.example.com", "localhost:8080"], true],
      [[], false],
      [["*"], false],
      [["*.com"], false],
      [["https://api.example.com"], false],
    ])("%j", (hosts, valid) =>
      expect(ValidateHosts(hosts) === true).toBe(valid),
    );

    it.each([
      ["https://api.example.com/x", ["api.example.com"], true],
      ["https://api.example.com:8443/x", ["api.example.com"], true],
      ["https://api.example.com:8443/x", ["api.example.com:443"], false],
      ["https://a.b.example.com", ["*.example.com"], true],
      ["https://example.com", ["*.example.com"], false],
      ["https://evilexample.com", ["*.example.com"], false],
      ["https://api.example.com.evil.org", ["api.example.com"], false],
      ["https://api.example.com@evil.org", ["api.example.com"], false],
      ["nope", ["api.example.com"], false],
      ["https://api.example.com", null, false],
    ])("%s with %j", (url, hosts, allowed) =>
      expect(IsHostAllowed(url as string, hosts as any)).toBe(allowed),
    );
  });

  it("validates names and paths", () => {
    expect(ValidateTokenPath("data.accessToken", "body")).toBe(true);
    expect(ValidateTokenPath("data[0]", "body")).not.toBe(true);
    expect(ValidateTokenPath("X-Auth-Token", "header")).toBe(true);
    expect(ValidateTokenPath("a b", "header")).not.toBe(true);
    expect(ValidateSendName("Authorization", "header")).toBe(true);
    expect(ValidateSendName("api key", "query")).not.toBe(true);
    expect(ValidateBootstrapServers(["k1:9092"])).toBe(true);
    expect(ValidateBootstrapServers(["k1"])).not.toBe(true);
  });

  describe("store", () => {
    it("writes the Secret, then restarts Kestra", async () => {
      await CredentialStore.Apply({ PASSWORD_CRM: "p4ss", TOKEN_X: null });
      expect(calls.map((c) => c.path)).toEqual([
        "/api/v1/namespaces/tenant-a/secrets/kestra-credentials",
        "/apis/apps/v1/namespaces/tenant-a/deployments/kestra",
      ]);
      expect(calls[0].body).toEqual({
        data: {
          SECRET_PASSWORD_CRM: EncodeForKestra("p4ss"),
          SECRET_TOKEN_X: null,
        },
      });
    });

    it("does nothing without changes", async () => {
      await CredentialStore.Apply({});
      expect(calls).toEqual([]);
    });

    it("says what failed, without the answer", async () => {
      statuses = [403];
      await expect(CredentialStore.Apply({ A: "p4ss" })).rejects.toThrow(
        /^Secret kestra-credentials: Kubernetes answered 403$/,
      );
      expect(calls).toHaveLength(1);
    });
  });

  describe("hooks", () => {
    const req = (user?: any, docs: any[] = []) =>
      ({
        user,
        context: {},
        payload: {
          find: jest.fn(async () => ({ docs })),
          findByID: jest.fn(async () => stored),
        },
      }) as any;
    const take = (data: any, r = req(), originalDoc?: any) =>
      (TakeCredentialSecrets as any)({
        data,
        originalDoc,
        operation: originalDoc ? "update" : "create",
        req: r,
      });

    it("store what was taken out, once", async () => {
      const r = req();
      const data = take({ ...basic, password: "p4ss", loginUrl: "x" }, r);
      expect(data).not.toHaveProperty("password");
      expect(data.loginUrl).toBeNull();
      expect(data.secretsUpdatedAt).toEqual(expect.any(String));
      const args = { doc: { id: "c1" }, operation: "create", req: r } as any;
      await StoreCredentialSecrets(args);
      await StoreCredentialSecrets(args);
      expect(calls).toHaveLength(2);
    });

    it("don't restart Kestra when no secret changed", async () => {
      const r = req();
      take({ description: "x" }, r, stored);
      await StoreCredentialSecrets({
        doc: stored,
        operation: "update",
        req: r,
      } as any);
      expect(calls).toEqual([]);
    });

    it.each([{ name: "other" }, { type: "bearer" }])("refuse %j", (change) =>
      expect(() => take(change, req(), stored)).toThrow(),
    );

    it("answer 501 without Kestra and 502 when Kubernetes refuses", async () => {
      statuses = [500];
      const r = req();
      take({ ...basic, password: "p4ss" }, r);
      await expect(
        StoreCredentialSecrets({
          doc: { id: "c1" },
          operation: "create",
          req: r,
        } as any),
      ).rejects.toMatchObject({ status: 502 });
      CredentialStoreDeps.env = () => ({});
      expect(() => take({ ...basic, password: "p4ss" })).toThrow(
        expect.objectContaining({ status: 501 }),
      );
    });

    it("refuse to delete one in use, and name the pipelines only to who sees them all", async () => {
      const used = [{ name: "Orders" }];
      const admin = { id: "a", roles: ["admin"] };
      const other = { id: "b", roles: ["integrator"] };
      const refuse = (user: any, docs: any[]) =>
        RefuseWhenUsed({ id: "c1", req: req(user, docs) } as any);
      await expect(refuse(admin, used)).rejects.toThrow(/Orders/);
      await expect(refuse(other, used)).rejects.toThrow(/credential\.$/);
      await expect(refuse(admin, [])).resolves.toBeUndefined();
    });

    it("remove the values after a deletion", async () => {
      await RemoveCredentialSecrets({ doc: stored } as any);
      expect(calls[0].body).toEqual({ data: { SECRET_PASSWORD_CRM: null } });
    });
  });

  describe("in a pipeline", () => {
    const credential = { ...stored, owner: "u1" };
    const pipeline = (name = "crm", url = "https://api.example.com/x") => ({
      publications: [{ blockType: "http", url, credential: name }],
    });
    const check = (data: any, user: any, originalDoc?: any) =>
      (CheckCredentials as any)({
        data,
        originalDoc,
        req: {
          user,
          payload: {
            find: async ({ where }: any) => ({
              docs: where.name.in.includes("crm") ? [credential] : [],
            }),
          },
        },
      });
    const owner = { id: "u1", roles: ["integrator"] };
    const other = { id: "u2", roles: ["integrator"] };
    const admin = { id: "u3", roles: ["pipelines-admin"] };

    it("only the owner and administrators can use it", async () => {
      await expect(check(pipeline(), owner)).resolves.toBeDefined();
      await expect(check(pipeline(), admin)).resolves.toBeDefined();
      await expect(check(pipeline(), other)).rejects.toThrow();
      // An administrator put it there: the owner of the pipeline can go on.
      await expect(check(pipeline(), other, pipeline())).resolves.toBeDefined();
    });

    it("must exist and may only go to its servers", async () => {
      await expect(check(pipeline("nope"), admin)).rejects.toThrow();
      await expect(
        check(pipeline("crm", "https://evil.example.org"), admin),
      ).rejects.toThrow();
    });

    it("can be named while it waits for its secret, but not run", async () => {
      Object.assign(credential, { missingSecrets: ["password"] });
      await expect(check(pipeline(), admin)).resolves.toBeDefined();
      const enabled = { enabled: true };
      await expect(
        check({ ...pipeline(), ...enabled }, admin),
      ).rejects.toMatchObject({
        data: [
          {
            field: "publications.0.credential",
            message: expect.stringContaining("waiting for its secret"),
          },
        ],
      });
      // Also when the update only enables it.
      await expect(check(enabled, admin, pipeline())).rejects.toThrow();
      Object.assign(credential, { missingSecrets: [] });
      await expect(check(enabled, admin, pipeline())).resolves.toBeDefined();
    });

    it("must be of the right type", () => {
      const use = { field: "f", name: "crm", kind: "smtp" as const };
      expect(CredentialMismatch(use, credential)).toMatch(/type basic/);
    });
  });

  it("webhooks never get this collection", () => {
    const attached: string[] = [];
    ConfigUtils.prototype.AttachWebHooks.call(
      {
        webHooks: {
          AttachToCollection: (c: any) => attached.push(c.slug),
        },
      } as any,
      [{ slug: "stories" }, { slug: PipelineCredentials.slug }] as any,
    );
    expect(attached).toEqual(["stories"]);
  });

  it("offers every type", () => {
    const type: any = PipelineCredentials.fields.find(
      (f: any) => f.name === "type",
    );
    expect(type.options.map((o: any) => o.value)).toEqual([
      ...CREDENTIAL_TYPES,
    ]);
  });
});

describe("full addresses", () => {
  const allows = (url: string, hosts?: string[]) => {
    const [, source] = AllowedServers(url, hosts).match(/^\/(.*)\/i$/)!;
    const pattern = new RegExp(source, "i");
    return (address: string) => pattern.test(address);
  };

  it("stay on the step's own server without a credential", () => {
    const ok = allows("https://api.example.com/v1");
    expect(ok("https://api.example.com/v2?page=2")).toBe(true);
    expect(ok("https://api.example.com")).toBe(true);
    for (const address of [
      "http://api.example.com/",
      "https://api.example.com:8443/",
      "https://api.example.com.evil.org/",
      "https://api.example.com@evil.org/",
      "https://apixexample.com/",
      "https://evil.org/https://api.example.com/",
      "//api.example.com/",
    ]) {
      expect(ok(address)).toBe(false);
    }
  });

  it("can go to the servers of the credential", () => {
    const ok = allows("https://a.example.com/", [
      "b.example.com",
      "c.example.com:8443",
      "*.files.example.com",
    ]);
    expect(ok("https://b.example.com/x")).toBe(true);
    expect(ok("https://b.example.com:444/x")).toBe(true);
    expect(ok("https://c.example.com:8443/x")).toBe(true);
    expect(ok("https://c.example.com/x")).toBe(false);
    expect(ok("https://eu.files.example.com/x")).toBe(true);
    expect(ok("https://files.example.com/x")).toBe(false);
    expect(ok("https://evil.org/.files.example.com/")).toBe(false);
  });

  it("takes one or two words before a key, as Mzinga's own keys need", () => {
    const all = (fields: any[]): any[] =>
      fields.flatMap((f) => [f, ...all(f.fields || [])]);
    const { validate } = all(PipelineCredentials.fields).find(
      (f) => f.name === "sendPrefix",
    );
    const check = (value: string) =>
      validate(value, {
        data: { type: "api-key" },
        siblingData: { type: "api-key" },
      });
    for (const good of ["", "Bearer", "api-clients API-Key"]) {
      expect(check(good)).toBe(true);
    }
    for (const bad of ["a b c", "a  b", " a", "a:", "a\nb"]) {
      expect(check(bad)).toMatch("one or two words");
    }
  });
});
