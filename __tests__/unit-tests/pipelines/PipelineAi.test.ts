import jsonata from "jsonata";
import PipelineCredentials, {
  TakeCredentialSecrets,
} from "../../../src/collections/PipelineCredentials";
import {
  CredentialMismatch,
  CredentialUses,
  TakeSecrets,
  ValidateAiAddress,
  ValidateAiModels,
} from "../../../src/pipelines/CredentialModel";
import { CredentialStoreDeps } from "../../../src/pipelines/CredentialStore";
import { GenerateFlow } from "../../../src/pipelines/FlowGenerator";
import {
  ValidateAiClasses,
  ValidateAiFieldName,
} from "../../../src/pipelines/PipelineModel";

const ai = (x = {}) => ({
  name: "our-ai",
  type: "ai" as const,
  provider: "openai",
  models: ["m1", "m2"],
  storedSecrets: ["apiKey"],
  ...x,
});
const generate = (step = {}, credential = {}) =>
  GenerateFlow(
    {
      id: "abc",
      name: "Test",
      enabled: true,
      trigger: {
        type: "event",
        collectionSlug: "contacts",
        operations: ["create"],
      },
      steps: [
        {
          blockType: "ai",
          name: "AI",
          task: "ask",
          credential: "our-ai",
          instructions: "Be brief.",
          ...step,
        },
      ],
      publications: [{ blockType: "mzinga", collectionSlug: "copies" }],
    } as any,
    new Map([["our-ai", ai(credential) as any]]),
    { mzingaUrl: "http://mzinga-api:3000" },
  ) as any;
const task = (flow: any, id: string) =>
  flow.tasks.find((t: any) => t.id === id);
/** What the next step gets, as the JSONata of the last task makes it. */
const result = async (step: any, answer: unknown) =>
  JSON.parse(
    await jsonata(task(generate(step), "step1").expression).evaluate({
      input: { a: null },
      answer,
      model: "m1",
      tokens: 5,
    }),
  );
const refused = (step: any, answer: unknown) =>
  result(step, answer).then(
    () => "accepted",
    (error) => String(error.message ?? error),
  );

describe("AI steps", () => {
  it("send the data apart from the instructions", () => {
    const call = task(generate(), "step1_call");
    expect(call).toMatchObject({
      type: "io.kestra.plugin.ai.completion.ChatCompletion",
      provider: {
        type: "io.kestra.plugin.ai.provider.OpenAI",
        modelName: "m1",
        apiKey: "{{ secret('APIKEY_OUR_AI') }}",
      },
      messages: [
        { type: "SYSTEM", content: "Be brief." },
        { type: "USER", content: "{{ outputs.step1_request.value.text }}" },
      ],
      configuration: { maxToken: 4000 },
      retry: { maxAttempts: 5 },
    });
  });

  it.each([
    ["gemini", "GoogleGemini", {}],
    ["anthropic", "Anthropic", {}],
    ["mistral", "MistralAI", {}],
    [
      "azure-openai",
      "AzureOpenAI",
      { endpoint: "https://example.openai.azure.com" },
    ],
    ["ollama", "Ollama", { endpoint: "https://example.openai.azure.com" }],
    ["compatible", "OpenAI", { baseUrl: "https://example.openai.azure.com" }],
  ])("use the provider %s", (provider, type, address) => {
    const made = task(
      generate(
        { model: "m2" },
        { provider, address: "https://example.openai.azure.com/" },
      ),
      "step1_call",
    ).provider;
    const { apiKey, ...rest } = made;
    expect(rest).toEqual({
      type: `io.kestra.plugin.ai.provider.${type}`,
      modelName: "m2",
      ...address,
    });
    expect(Boolean(apiKey)).toBe(provider !== "ollama");
  });

  it("need no key for a server of their own", () => {
    const flow = generate(
      {},
      { provider: "compatible", address: "http://a/v1", storedSecrets: [] },
    );
    expect(task(flow, "step1_call").provider.apiKey).toBe("none");
  });

  it("get a text, and never an empty one", async () => {
    const run = (input: string | undefined, data: unknown) =>
      jsonata(task(generate({ input }), "step1_request").expression).evaluate(
        data,
      );
    expect((await run("text", { text: "Hi" })).text).toBe("Hi");
    expect((await run(undefined, { b: 1 })).text).toBe('{"b":1}');
    for (const data of [{}, { text: null }, { text: " " }]) {
      await expect(run("text", data)).rejects.toMatchObject({
        message: expect.stringContaining("no text"),
      });
    }
  });

  it("stop when the answer was cut off", () => {
    expect(task(generate(), "step1_check").runIf).toContain("== 'LENGTH'");
  });

  it("hand on what they got and the answer", async () => {
    expect(await result({}, "Hello")).toEqual({
      input: { a: null },
      answer: "Hello",
      model: "m1",
      tokens: 5,
    });
    expect(await refused({}, "")).toContain("no answer");
    expect(await refused({}, null)).toContain("no answer");
  });

  it("accept only the classes", async () => {
    const step = { task: "classify", classes: ["Bug", "New idea"] };
    for (const said of ["Bug", " bug.\n", '"BUG"', "**Bug**"]) {
      expect((await result(step, said)).answer).toBe("Bug");
    }
    expect((await result(step, "new idea")).answer).toBe("New idea");
    for (const said of ["Bug or New idea", "", "I think it is a Bug", null]) {
      expect(await refused(step, said)).toContain("none of the classes");
    }
  });

  it("extract every field, null when it isn't there", async () => {
    const step = {
      task: "extract",
      fields: [{ name: "due", description: "The date" }, { name: "total" }],
    };
    const { answer } = await result(step, { due: "2026-12-24", other: 1 });
    expect(answer).toEqual({ due: "2026-12-24", total: null });
    expect((await result(step, { due: "", total: "1" })).answer).toEqual({
      due: null,
      total: "1",
    });
    for (const said of [{ other: 1 }, {}, "due", null, [1, 2]]) {
      expect(await refused(step, said)).toContain("none of the fields");
    }
    const one = { task: "extract", fields: [{ name: "due" }] };
    expect((await result(one, { due: "x" })).answer).toEqual({ due: "x" });
    expect(task(generate(step), "step1_call")).toMatchObject({
      jsonFields: ["due", "total"],
      systemMessage: expect.stringContaining("- due: The date"),
    });
  });

  it("refuse expressions in what the user writes", () => {
    expect(() => generate({ instructions: "{{ secret('X') }}" })).toThrow(
      "not allowed",
    );
  });

  it("use only the models of the credential", () => {
    const [use] = CredentialUses({
      steps: [{ blockType: "ai", credential: "our-ai", model: "m3" }],
    });
    expect(CredentialMismatch(use, ai())).toContain("m3");
    expect(CredentialMismatch({ ...use, model: "m2" }, ai())).toBeNull();
    expect(CredentialMismatch({ ...use, model: null }, ai())).toBeNull();
    expect(
      CredentialMismatch(use, { name: "x", type: "bearer" } as any),
    ).toContain("can't be used here");
  });

  it("check classes and field names", () => {
    expect(ValidateAiClasses(["a", "b"])).toBe(true);
    for (const list of [["a"], ["a", "A "], ["a", ""], ["a", "b\nc"], null]) {
      expect(ValidateAiClasses(list)).not.toBe(true);
    }
    expect(ValidateAiFieldName("invoice_number")).toBe(true);
    expect(ValidateAiFieldName("invoice number")).not.toBe(true);
  });
});

describe("AI credentials", () => {
  const save = (data: any, roles: string[] | null, originalDoc?: any) =>
    TakeCredentialSecrets({
      data,
      originalDoc,
      operation: originalDoc ? "update" : "create",
      req: { user: roles && { roles }, context: {} },
    } as any);
  const own = {
    name: "local",
    type: "ai",
    provider: "ollama",
    address: "http://ollama.example.com:11434",
    models: ["m"],
  };
  const problemOf = (data: any, roles: string[] | null, doc?: any) => {
    try {
      save(data, roles, doc);
      return null;
    } catch (error) {
      return (error as any).data.map((p: any) => p.field).join();
    }
  };

  beforeEach(() => {
    CredentialStoreDeps.env = () => ({
      KUBERNETES_SERVICE_HOST: "10.0.0.1",
      MZINGA_KESTRA_CREDENTIALS_SECRET: "s",
      MZINGA_KESTRA_DEPLOYMENT: "d",
    });
    CredentialStoreDeps.files = {
      readFileSync: () => "x",
      existsSync: () => true,
    } as any;
  });
  afterEach(() => {
    CredentialStoreDeps.env = () => process.env;
    delete CredentialStoreDeps.files;
  });

  it("only admins choose a server freely", () => {
    const doc = { ...own, id: "1", storedSecrets: [] };
    const other = { ...own, address: "http://10.0.0.1" };
    expect(problemOf(own, ["admin"])).toBeNull();
    expect(problemOf(own, null)).toBeNull();
    for (const roles of [["pipelines-admin"], ["custom"]]) {
      expect(problemOf(own, roles)).toBe("address");
      expect(problemOf(other, roles, doc)).toBe("address");
      expect(problemOf({ provider: "compatible" }, roles, doc)).toContain(
        "address",
      );
      // The rest of the credential can change.
      expect(problemOf({ ...doc, models: ["n"] }, roles, doc)).toBeNull();
    }
  });

  it("everyone can use a known provider", () => {
    const azure = {
      ...own,
      provider: "azure-openai",
      address: "https://example.openai.azure.com",
      apiKey: "k",
    };
    expect(problemOf(azure, ["custom"])).toBeNull();
    const saved: any = save({ ...own, provider: "gemini", apiKey: "k" }, [
      "custom",
    ]);
    expect(saved).toMatchObject({ provider: "gemini", address: null });
    expect(saved).not.toHaveProperty("apiKey");
  });

  it("need a key, except for a server of their own", () => {
    expect(problemOf({ ...own, provider: "openai" }, ["admin"])).toBe("apiKey");
    expect(problemOf(own, ["admin"])).toBeNull();
  });

  it("ask for the key again when it would go somewhere else", () => {
    const doc = ai({ id: "1", provider: "compatible", address: "http://a" });
    const taken = (data: any) =>
      TakeSecrets(data, doc as any).problems.map((p) => p.field);
    expect(taken({ address: "http://b" })).toEqual(["apiKey"]);
    expect(taken({ provider: "openai" })).toEqual(["apiKey"]);
    expect(taken({ models: ["x"] })).toEqual([]);
  });

  it("take only Azure's own servers for Azure", () => {
    const valid = (value: string) => ValidateAiAddress(value, "azure-openai");
    expect(valid("https://example.openai.azure.com")).toBe(true);
    expect(valid("https://example.services.ai.azure.com/")).toBe(true);
    for (const bad of [
      "http://example.openai.azure.com",
      "https://example.openai.azure.com.evil.example",
      "https://evil.example/.openai.azure.com",
      "https://evil.example?x=.openai.azure.com",
      "https://a@evil.example/a.openai.azure.com",
    ]) {
      expect(valid(bad)).not.toBe(true);
    }
  });

  it("check the names of the models", () => {
    expect(ValidateAiModels(["qwen2.5:0.5b", "meta/llama-4"])).toBe(true);
    expect(ValidateAiModels([])).not.toBe(true);
    expect(ValidateAiModels(["a b"])).not.toBe(true);
  });

  it("follow the allowed servers of the installation", () => {
    const { validate } = PipelineCredentials.fields.find(
      (f: any) => f.name === "provider",
    ) as any;
    const check = () => validate("openai", { siblingData: { type: "ai" } });
    const before = process.env.HOOKS_ALLOWED_URL_PATTERNS;
    try {
      delete process.env.HOOKS_ALLOWED_URL_PATTERNS;
      expect(check()).toBe(true);
      process.env.HOOKS_ALLOWED_URL_PATTERNS = "*.example.com";
      expect(check()).toContain("api.openai.com");
    } finally {
      if (before === undefined) {
        delete process.env.HOOKS_ALLOWED_URL_PATTERNS;
      } else {
        process.env.HOOKS_ALLOWED_URL_PATTERNS = before;
      }
    }
  });
});
