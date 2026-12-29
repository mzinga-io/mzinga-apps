import Pipelines, {
  ADMINISTRATION_COLLECTIONS,
  CheckDefinition,
  KeepStateOnRestore,
  SetOwner,
  ValidatePipelineCollection,
  ValidateTargetCollection,
} from "../../../src/collections/Pipelines";
import {
  ArePipelinesEnabled,
  CleanTrigger,
  FindUnknownBlocks,
  FindKestraExpressions,
  FindPageProblems,
  ValidateAcceptStatuses,
  ValidateAmqpName,
  ValidateCredentialName,
  ValidateHeaderName,
  ValidateHeaderValue,
  ValidateJsonata,
  ValidateLanguages,
  ValidatePageNext,
  ValidatePageParameter,
  ValidatePublications,
  ValidateRecipients,
  ValidateTopic,
} from "../../../src/pipelines/PipelineModel";
import { RolesRegistry } from "../../../src/utils/RolesRegistry";

const user = (role: string, id = "u1", collection = "users") => ({
  id,
  roles: [role],
  collection,
});
const args = (u?: unknown) => ({ req: { user: u, context: {} } }) as any;

describe("pipelines", () => {
  beforeEach(() =>
    RolesRegistry.SetCustomRoles([
      { id: "integrator", pipelines: true },
      { id: "reader" },
    ]),
  );
  afterEach(() => RolesRegistry.SetCustomRoles([]));

  describe("all pages of a list", () => {
    const http = (x: any) => ({
      blockType: "http",
      method: "GET",
      responseFormat: "json",
      ...x,
    });
    it.each([
      [{ pages: { type: "link" } }, null],
      [{ method: undefined, pages: { type: "link" } }, null],
      [{ method: "DELETE", pages: {} }, null],
      [{ method: "PUT", pages: { type: "link" } }, "Only GET and POST"],
      [{ responseFormat: "text", pages: { type: "page" } }, "answers in JSON"],
      [{ pages: { type: "page", parameterIn: "body" } }, "needs POST"],
      [{ pages: { type: "link", parameterIn: "body" } }, null],
      [{ method: "POST", pages: { type: "page", parameterIn: "body" } }, null],
      [
        {
          method: "POST",
          contentType: "text/plain",
          pages: { type: "page", parameterIn: "body" },
        },
        "body in JSON",
      ],
    ])("checks the step around it: %j", (step, message) => {
      for (const [steps, field] of [
        [[http(step)], "steps.0.pages.type"],
        [
          [{ blockType: "forEach", steps: [http(step)] }],
          "steps.0.steps.0.pages.type",
        ],
      ] as [any[], string][]) {
        expect(FindPageProblems({ steps })).toEqual(
          message ? [{ field, message: expect.stringContaining(message) }] : [],
        );
      }
    });
    it("is refused on save", () => {
      expect(() =>
        CheckDefinition({
          data: { steps: [http({ method: "PUT", pages: { type: "link" } })] },
        } as any),
      ).toThrow();
    });
    it("asks for the settings of the chosen type only", () => {
      expect(ValidatePageNext("", { type: "address" })).toMatch("required");
      expect(ValidatePageNext("", { type: "cursor" })).toMatch("one of them");
      expect(
        ValidatePageNext("a", { type: "cursor", nextHeader: "b" }),
      ).toMatch("one of them");
      expect(ValidatePageNext("", { type: "cursor", nextHeader: "b" })).toBe(
        true,
      );
      expect(ValidatePageNext("", { type: "page" })).toBe(true);
      expect(ValidatePageParameter("", { type: "page" })).toMatch("required");
      expect(ValidatePageParameter("", { type: "link" })).toBe(true);
      expect(ValidatePageParameter("", undefined)).toBe(true);
    });
  });

  it("titles the rows of the form with the step's name or the target", () => {
    const { steps, publications }: any = CheckDefinition({
      data: {
        steps: [
          { blockType: "jsonata", name: "Map", blockName: "old" },
          {
            blockType: "forEach",
            name: "Each",
            steps: [{ blockType: "http", name: "Look up", method: "GET" }],
          },
        ],
        publications: [
          { blockType: "mzinga", collectionSlug: "contacts" },
          { blockType: "http", url: "https://crm.example.com/x" },
          { blockType: "amqp", exchange: "orders" },
          { blockType: "kafka", topic: "news" },
          { blockType: "email", to: ["a@example.com", "b@example.com"] },
          { blockType: "email" },
        ],
      },
    } as any);
    const titles = (blocks: any[]) => blocks.map((b) => b.blockName);
    expect(titles(steps)).toEqual(["Map", "Each"]);
    expect(titles(steps[1].steps)).toEqual(["Look up"]);
    expect(titles(publications)).toEqual([
      "contacts",
      "crm.example.com/x",
      "orders",
      "news",
      "a@example.com, b@example.com",
      null,
    ]);
  });

  describe("flag", () => {
    const slugs = (value?: string) => {
      const before = process.env.KESTRA_ENABLED;
      if (value === undefined) delete process.env.KESTRA_ENABLED;
      else process.env.KESTRA_ENABLED = value;
      let result: string[] = [];
      jest.isolateModules(() => {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        result = require("../../../src/collections").collections.map(
          (c: any) => c.slug,
        );
      });
      if (before === undefined) delete process.env.KESTRA_ENABLED;
      else process.env.KESTRA_ENABLED = before;
      return result;
    };
    it("registers the collection only when it is on", () => {
      expect(slugs()).not.toContain("pipelines");
      expect(slugs("false")).not.toContain("pipelines");
      expect(slugs("true")).toContain("pipelines");
    });
    it("accepts true and 1", () => {
      expect(
        ["true", " TRUE ", "1"].map((v) =>
          ArePipelinesEnabled({ KESTRA_ENABLED: v }),
        ),
      ).toEqual([true, true, true]);
      expect(
        ["", "0", "no", undefined].some((v) =>
          ArePipelinesEnabled({ KESTRA_ENABLED: v }),
        ),
      ).toBe(false);
      expect(ArePipelinesEnabled(undefined)).toBe(false);
    });
  });

  describe("access", () => {
    const access = Pipelines.access as any;
    it("gives admin and pipelines-admin every pipeline", () => {
      for (const role of ["admin", "pipelines-admin"]) {
        for (const op of [
          "create",
          "read",
          "update",
          "delete",
          "readVersions",
        ]) {
          expect(access[op](args(user(role)))).toBe(true);
        }
      }
    });
    it("limits custom roles to the pipelines they own, versions included", () => {
      const a = args(user("integrator"));
      expect(access.create(a)).toBe(true);
      for (const op of ["read", "update", "delete"]) {
        expect(access[op](a)).toEqual({ owner: { equals: "u1" } });
      }
      expect(access.readVersions(a)).toEqual({
        "parent.owner": { equals: "u1" },
      });
    });
    it("refuses everyone else", () => {
      for (const u of [
        undefined,
        user("editor"),
        user("public"),
        user("reader"),
      ]) {
        for (const op of [
          "create",
          "read",
          "update",
          "delete",
          "readVersions",
        ]) {
          expect(access[op](args(u))).toBe(false);
        }
      }
    });
  });

  describe("owner", () => {
    const run = (u: any, data: any, operation = "create", originalDoc?: any) =>
      SetOwner({ ...args(u), data, operation, originalDoc } as any) as any;
    it("is always the creator for a custom role", () => {
      expect(run(user("integrator"), { owner: "u2" }).owner).toBe("u1");
    });
    it("can be chosen by pipelines-admin, and defaults to the creator", () => {
      expect(run(user("pipelines-admin"), { owner: "u2" }).owner).toBe("u2");
      expect(run(user("pipelines-admin"), {}).owner).toBe("u1");
    });
    it("can't be changed by a custom role", () => {
      expect(
        run(user("integrator"), { owner: "u2" }, "update", {
          owner: { id: "u1" },
        }).owner,
      ).toBe("u1");
      expect(
        run(user("pipelines-admin"), { owner: "u2" }, "update", { owner: "u1" })
          .owner,
      ).toBe("u2");
    });
    it("is a person: API clients get none, and need pipelines-admin", () => {
      expect(
        run(user("pipelines-admin", "c1", "api-clients"), {}).owner,
      ).toBeUndefined();
      expect(() => run(user("integrator", "c1", "api-clients"), {})).toThrow(
        /pipelines-admin/,
      );
    });
  });

  describe("restoring a version", () => {
    const restore = (doc: any, previousDoc: any, context = {}) => {
      const updateOne = jest.fn();
      const result = KeepStateOnRestore({
        doc,
        previousDoc,
        operation: "update",
        req: { context, payload: { db: { updateOne } } },
      } as any);
      return { updateOne, result };
    };
    it("keeps the owner and enabled", async () => {
      const { updateOne, result } = restore(
        { id: "p", name: "old", owner: "u1", enabled: true },
        { id: "p", name: "new", owner: { id: "u2" }, enabled: false },
      );
      expect(await result).toEqual({
        id: "p",
        name: "old",
        owner: "u2",
        enabled: false,
      });
      expect(updateOne).toHaveBeenCalledWith(
        expect.objectContaining({
          id: "p",
          data: { owner: "u2", enabled: false },
        }),
      );
    });
    it("of an administration collection is for admins only", async () => {
      const old = { id: "p", trigger: { collectionSlug: "users" } };
      const run = (role: string) =>
        KeepStateOnRestore({
          doc: old,
          previousDoc: { id: "p" },
          operation: "update",
          req: {
            context: {},
            user: user(role),
            payload: { db: { updateOne: jest.fn() } },
          },
        } as any);
      await expect(run("pipelines-admin")).rejects.toThrow(/admins/);
      expect((await run("admin")).trigger.collectionSlug).toBe("users");
    });
    it("leaves normal changes alone", async () => {
      const req = args(user("pipelines-admin")).req;
      SetOwner({
        req,
        data: { owner: "u2" },
        operation: "update",
        originalDoc: { owner: "u1" },
      } as any);
      const { updateOne, result } = restore(
        { id: "p", owner: "u2" },
        { owner: "u1" },
        req.context,
      );
      expect((await result).owner).toBe("u2");
      expect(updateOne).not.toHaveBeenCalled();
    });
  });

  describe("Kestra expressions", () => {
    it("are found in every text, with the path", () => {
      const found = FindKestraExpressions({
        name: "{{ secret('X') }}",
        steps: [{ expression: "ok" }, { expression: "a{%b" }],
        publications: [{ headers: [{ value: "{# x" }] }],
        onError: { emails: ["a@example.com"] },
        count: 1,
        when: new Date(),
        nothing: null,
      }).map((p) => p.field);
      expect(found).toEqual([
        "name",
        "steps.1.expression",
        "publications.0.headers.0.value",
      ]);
    });
    it("are found in object keys", () => {
      expect(FindKestraExpressions({ a: { "{{x}}": 1 } })).toHaveLength(1);
    });
    it("leave JSONata objects alone", () => {
      expect(FindKestraExpressions('{"a":{"b":{"c":1}}}')).toEqual([]);
    });
    it("stop the save", () => {
      expect(() =>
        CheckDefinition({ data: { description: "{{ x }}" } } as any),
      ).toThrow();
    });
  });

  it("empties the fields of other trigger types", () => {
    expect(
      CleanTrigger({
        type: "schedule",
        schedule: "0 2 * * *",
        collectionSlug: "x",
        operations: ["create"],
        languages: ["it"],
        ownChanges: true,
        queue: "q",
        condition: "true",
      }),
    ).toMatchObject({
      type: "schedule",
      schedule: "0 2 * * *",
      collectionSlug: null,
      operations: [],
      languages: [],
      ownChanges: null,
      queue: null,
      topic: null,
      condition: "true",
    });
  });

  it.each([
    [undefined, true],
    [[], true],
    [["it", "pt-BR"], true],
    [["fr"], "Not a language of this Mzinga: fr"],
    [["i t"], "Use a list"],
    ["it", "Use a list"],
  ])("checks the languages: %j", (value, expected) => {
    const result = ValidateLanguages(value, ["it", "en", "pt-BR"]);
    if (expected === true) {
      expect(result).toBe(true);
    } else {
      expect(result).toContain(expected);
    }
  });

  it("accepts a language when the list isn't known", () => {
    expect(ValidateLanguages(["fr"])).toBe(true);
  });

  describe("target collection", () => {
    const collections = {
      crm: {
        config: {
          slug: "crm",
          fields: [{ name: "code", type: "text" }],
          custom: { externalIdField: "code" },
        },
      },
      broken: {
        config: {
          slug: "broken",
          fields: [],
          custom: { externalIdField: "code" },
        },
      },
      plain: { config: { slug: "plain", fields: [] } },
      users: { config: { slug: "users", fields: [] } },
    };
    const check = (slug: unknown) =>
      ValidateTargetCollection(slug, { payload: { collections } } as any);
    it("needs an external ID", () => {
      expect(check("crm")).toBe(true);
      expect(check("plain")).toMatch(/externalIdField/);
      expect(check("broken")).toMatch(/externalIdField/);
      expect(check("missing")).toMatch(/not a collection/);
    });
    it("is an administration collection for admins only", () => {
      const as = (role: string) => ({
        user: user(role),
        payload: { collections },
      });
      for (const role of ["pipelines-admin", "integrator"]) {
        expect(ValidatePipelineCollection("users", as(role))).toMatch(/admins/);
        expect(ValidateTargetCollection("users", as(role))).toMatch(/admins/);
        expect(ValidatePipelineCollection("plain", as(role))).toBe(true);
      }
      expect(ValidatePipelineCollection("users", as("admin"))).toBe(true);
      expect(ValidateTargetCollection("users", as("admin"))).toMatch(
        /externalIdField/,
      );
      for (const slug of [
        "users",
        "roles",
        "api-clients",
        "access-rules",
        "audit-log",
        "event-subscriptions",
        "customEntities",
        "pipelines",
      ]) {
        expect(ADMINISTRATION_COLLECTIONS).toContain(slug);
      }
    });
  });

  describe("requests and messages", () => {
    const block = (field: string, slug: string) =>
      (Pipelines.fields.find((f: any) => f.name === field) as any).blocks.find(
        (b: any) => b.slug === slug,
      );
    const validate = (b: any, name: string) =>
      b.fields.find((f: any) => f.name === name).validate;
    it("are the same for an API call and a publication", () => {
      const step = block("steps", "http");
      const target = block("publications", "http");
      for (const name of ["url", "headers", "credential", "request"]) {
        expect(step.fields.some((f: any) => f.name === name)).toBe(true);
        expect(target.fields.some((f: any) => f.name === name)).toBe(true);
      }
      expect(
        step.fields.find((f: any) => f.name === "method").options,
      ).toContain("GET");
      expect(
        target.fields.find((f: any) => f.name === "method").options,
      ).not.toContain("GET");
    });
    it("keep the server fixed and free of secrets", () => {
      const url = validate(block("steps", "http"), "url");
      expect(url("https://api.example.com/v1")).toBe(true);
      expect(url("https://a:b@example.com")).toMatch(/credential/);
      expect(url("https://example.com/#x")).toMatch(/#/);
      expect(url("ftp://example.com")).not.toBe(true);
    });
    it("take optional JSONata for the variable parts", () => {
      const request = validate(block("publications", "http"), "request");
      expect(request(undefined)).toBe(true);
      expect(request('{"path": "/" & code}')).toBe(true);
      expect(request("{")).toMatch(/JSONata/);
    });
    it("need a fixed subject or routing key only without a message", () => {
      const subject = validate(block("publications", "email"), "subject");
      expect(subject("", { siblingData: {} })).toMatch(/required/);
      expect(subject("", { siblingData: { message: "$" } })).toBe(true);
      const key = validate(block("publications", "amqp"), "routingKey");
      expect(key("", { siblingData: {} })).toMatch(/required/);
      expect(key("", { siblingData: { message: "$" } })).toBe(true);
    });
    it("accept only 4xx answers as a result", () => {
      expect(ValidateAcceptStatuses([404, 409])).toBe(true);
      expect(ValidateAcceptStatuses(undefined)).toBe(true);
      expect(ValidateAcceptStatuses([500])).not.toBe(true);
      expect(ValidateAcceptStatuses([200])).not.toBe(true);
    });
  });

  it("repeats transformations and API calls for each item, not other lists", () => {
    const steps: any = Pipelines.fields.find((f: any) => f.name === "steps");
    const forEach = steps.blocks.find((b: any) => b.slug === "forEach");
    const inner = forEach.fields.find((f: any) => f.name === "steps");
    expect(inner.blocks.map((b: any) => b.slug)).toEqual([
      "jsonata",
      "http",
      "connector",
      "ai",
      "file",
      "storage",
      "lake",
    ]);
    expect(inner).toMatchObject({ required: true, minRows: 1, maxRows: 10 });
    const items = forEach.fields.find((f: any) => f.name === "items").validate;
    expect(items(undefined)).toBe(true);
    expect(items("a.")).toMatch(/JSONata/);
  });

  it("refuses steps it doesn't know, and a list inside a list", () => {
    const http = { blockType: "http" };
    expect(
      FindUnknownBlocks({
        steps: [
          { blockType: "forEach", steps: [http, { blockType: "forEach" }] },
          { blockType: "shell" },
        ],
        publications: [http, {}],
      }).map((p) => p.field),
    ).toEqual([
      "steps.0.steps.1.blockType",
      "steps.1.blockType",
      "publications.1.blockType",
    ]);
    expect(FindUnknownBlocks({ steps: null })).toEqual([]);
  });

  it("needs a target only when no step calls an API", () => {
    const http = { blockType: "http" };
    expect(ValidatePublications([], [])).not.toBe(true);
    expect(ValidatePublications([], [{ blockType: "jsonata" }])).not.toBe(true);
    expect(ValidatePublications(1, [])).toBe(true);
    expect(ValidatePublications([], [http])).toBe(true);
    expect(
      ValidatePublications(null, [{ blockType: "forEach", steps: [http] }]),
    ).toBe(true);
    expect(ValidatePublications(Array(11).fill(http), [])).not.toBe(true);
  });

  it("checks JSONata syntax", () => {
    expect(ValidateJsonata('{"a": data.doc.b & "x"}')).toBe(true);
    expect(ValidateJsonata("data.")).toMatch(/Not valid JSONata/);
    expect(ValidateJsonata(" ")).toMatch(/required/);
    expect(ValidateJsonata("1".repeat(20_001))).toMatch(/at most/);
  });

  it("checks names, addresses and headers", () => {
    expect(ValidateCredentialName("crm-prod", true)).toBe(true);
    expect(ValidateCredentialName("", false)).toBe(true);
    expect(ValidateCredentialName("", true)).not.toBe(true);
    expect(ValidateCredentialName("CRM key", true)).not.toBe(true);
    expect(ValidateAmqpName("orders.#", true)).toBe(true);
    expect(ValidateAmqpName("a\nb", true)).not.toBe(true);
    expect(ValidateAmqpName("é".repeat(128), true)).not.toBe(true);
    expect(ValidateTopic("orders.v1")).toBe(true);
    expect(ValidateTopic("a b")).not.toBe(true);
    expect(ValidateRecipients(["a@example.com"], true)).toBe(true);
    expect(ValidateRecipients(["a@example.com, b@example.com"], true)).not.toBe(
      true,
    );
    expect(ValidateRecipients([], true)).not.toBe(true);
    expect(ValidateHeaderName("X-Source")).toBe(true);
    for (const name of [
      "Authorization",
      "X-Api-Key",
      "Host",
      "bad name",
      "X-Mzinga-Hops",
    ]) {
      expect(ValidateHeaderName(name)).not.toBe(true);
    }
    expect(ValidateHeaderValue("a\r\nX: y")).not.toBe(true);
  });
});
