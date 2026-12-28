import { GenerateFlow } from "../../../src/pipelines/FlowGenerator";
import {
  CredentialMismatch,
  FitsUse,
} from "../../../src/pipelines/CredentialModel";
import {
  ValidateFieldNames,
  ValidateGlossary,
  ValidatePublications,
  ValidateTargetLanguages,
} from "../../../src/pipelines/PipelineModel";

const deepl: any = {
  name: "deepl",
  type: "deepl",
  deeplPlan: "pro",
  storedSecrets: ["apiKey"],
};
const llm: any = {
  name: "llm",
  type: "ai",
  provider: "openai",
  models: ["m1"],
  storedSecrets: ["apiKey"],
};
const flow = (step = {}) =>
  GenerateFlow(
    {
      id: "abc",
      name: "Test",
      enabled: true,
      trigger: {
        type: "event",
        collectionSlug: "stories",
        operations: ["update"],
      },
      steps: [
        {
          blockType: "translate",
          name: "t",
          collectionSlug: "stories",
          from: "en-US",
          to: ["it", "pt"],
          credential: "deepl",
          ...step,
        },
      ],
    } as any,
    new Map([
      ["deepl", deepl],
      ["llm", llm],
    ]),
    { mzingaUrl: "http://mzinga-api:3000" },
  );
const all = (tasks: any[]): any[] =>
  tasks.flatMap((t) => [t, ...all(t.tasks || [])]);

describe("The translation step", () => {
  it("asks Mzinga for the texts, translates them and gives them back", () => {
    const tasks = all(flow().tasks);
    const calls = tasks.filter((t) => t.type.endsWith(".Translation"));
    expect(calls.map((t) => [t.id, t.operation])).toEqual([
      ["step1_1_texts", "TEXTS"],
      ["step1_1_save", "SAVE"],
      ["step1_2_texts", "TEXTS"],
      ["step1_2_save", "SAVE"],
    ]);
    expect(calls[0]).toMatchObject({
      collection: "stories",
      url: "http://mzinga-api:3000",
      origin: "pipeline/abc",
      failOnRefusal: false,
    });
    const requests = tasks.filter((t) => /_batches_1_request$/.test(t.id));
    expect(requests[0].expression).toContain('"source_lang":"EN"');
    expect(requests[0].expression).toContain('"target_lang":"IT"');
    expect(requests[0].expression).not.toContain("formality");
    // DeepL writes a variant of Portuguese and of English.
    expect(requests[1].expression).toContain('"target_lang":"PT-PT"');
    expect(JSON.stringify(tasks)).toContain("https://api.deepl.com/v2/transl");
    expect(JSON.stringify(tasks)).toContain(
      `DeepL-Auth-Key \\" ~ secret('APIKEY_DEEPL')`,
    );
  });

  it("saves a draft and leaves corrections, unless it says so", () => {
    const request = (step?: object) =>
      all(flow(step).tasks).find((t) => t.id === "step1_1_request").expression;
    expect(request()).toContain('"saveAs":"draft"');
    expect(request()).toContain('"replaceCorrections":false');
    expect(request()).toContain("data.doc.id");
    const other = request({
      saveAs: "publish",
      replaceCorrections: true,
      document: "body.id",
      fields: ["title"],
    });
    expect(other).toContain('"saveAs":"publish"');
    expect(other).toContain('"replaceCorrections":true');
    expect(other).toContain('"fields":["title"]');
    expect(other).toContain("body.id");
  });

  it("works with an AI", () => {
    const ask = all(
      flow({ credential: "llm", instructions: "Be friendly." }).tasks,
    ).find((t) => t.id === "step1_1_batches_1_call");
    expect(ask.messages[0].content).toMatch(/to Italian \(it\)/);
    expect(ask.messages[0].content).toMatch(/Keep &amp; &lt; and &gt;/);
    expect(ask.messages[0].content).toMatch(/Be friendly\.$/);
    expect(() => flow({ credential: "llm", model: "m2" })).toThrow(/m2/);
  });

  it("is refused with settings that can't work", () => {
    expect(ValidateTargetLanguages([], "en")).toMatch(/Choose/);
    expect(ValidateTargetLanguages(["en"], "en")).toMatch(/another/);
    expect(ValidateTargetLanguages(["xx"], "en", ["en", "it"])).toMatch(/xx/);
    expect(ValidateTargetLanguages(["it"], "en", ["en", "it"])).toBe(true);
    expect(ValidateFieldNames(["title", "body.columns"])).toBe(true);
    expect(ValidateFieldNames(["a b"])).toMatch(/names/);
    expect(ValidateGlossary("x")).toMatch(/ID/);
    expect(ValidatePublications([], [{ blockType: "translate" }])).toBe(true);
    expect(FitsUse("deepl", "ai")).toBe(false);
    expect(FitsUse("deepl", "http")).toBe(false);
    expect(FitsUse("basic", "translate")).toBe(false);
    expect(
      CredentialMismatch(
        { field: "f", name: "deepl", kind: "translate" },
        deepl,
      ),
    ).toBeNull();
  });
});
