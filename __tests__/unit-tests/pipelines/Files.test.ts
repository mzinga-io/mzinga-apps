import { describe, expect, it } from "@jest/globals";
import jsonata from "jsonata";
import {
  CheckDefinition,
  UsesAdministrationCollection,
} from "../../../src/collections/Pipelines";
import Pipelines from "../../../src/collections/Pipelines";
import { GenerateFlow } from "../../../src/pipelines/FlowGenerator";
import {
  CREATE_FORMATS,
  FILE_TASKS,
  FindKestraExpressions,
  FindPageProblems,
  FindUnknownBlocks,
  READ_FORMATS,
  ValidatePublications,
} from "../../../src/pipelines/PipelineModel";

const FOLDER = "kestra:///mzinga/pipelines/abc/executions/";
const one = {
  uri: `${FOLDER}r1/tasks/t/1/a.csv`,
  name: "a.csv",
  type: "text/csv",
  size: 3,
};
const file = (x: any): any => ({ blockType: "file", name: "f", ...x });
const http = (x: any): any => ({
  blockType: "http",
  name: "h",
  method: "POST",
  url: "https://api.example.com/items",
  responseFormat: "json",
  ...x,
});
const mail = (x: any = {}): any => ({
  blockType: "email",
  credential: "mail",
  to: ["a@example.com"],
  subject: "Report",
  ...x,
});
const generate = (x: any): any =>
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
      steps: [],
      publications: [],
      ...x,
    } as any,
    new Map([
      [
        "mail",
        {
          name: "mail",
          type: "smtp",
          host: "smtp.example.com",
          port: 587,
          transportStrategy: "SMTP_TLS",
          from: "a@example.com",
          storedSecrets: [],
        } as any,
      ],
    ]),
    { mzingaUrl: "http://mzinga-api:3000" },
  );
const all = (tasks: any[]): any[] =>
  (tasks || []).flatMap((t) => [t, ...all(t.tasks)]);
const task = (flow: any, id: string) =>
  all(flow.tasks).find((t) => t.id === id);
const types = (flow: any) =>
  all(flow.tasks)
    .filter((t) => /^step1_/.test(t.id))
    .map((t) => t.type.split(".").pop());
const evaluate = async (expression: string, input: unknown) => {
  const value = await jsonata(expression).evaluate(input);
  const plain =
    typeof value === "string" ? value : JSON.parse(JSON.stringify(value));
  return plain;
};
/** What the first task of a file step prepares for this input. */
const prepare = (step: any, input: unknown) =>
  evaluate(
    task(generate({ steps: [file(step)] }), "step1_request").expression,
    input,
  );
const refused = async (step: any, input: unknown) =>
  prepare(step, input).then(
    () => "accepted",
    (e) => e.message,
  );

const tasks = [
  { task: "load", collectionSlug: "files" },
  { task: "save", collectionSlug: "files" },
  { task: "markdown" },
  { task: "zip" },
  { task: "unzip" },
  ...CREATE_FORMATS.map((createFormat) => ({ task: "create", createFormat })),
  ...READ_FORMATS.map((readFormat) => ({ task: "read", readFormat })),
];

describe("files in pipelines", () => {
  it("has every task in the form and in the generator", () => {
    expect(new Set(tasks.map((t) => t.task))).toEqual(new Set(FILE_TASKS));
    const steps = (Pipelines.fields as any[])
      .flatMap((f) => [f, ...(f.tabs || []).flatMap((t: any) => t.fields)])
      .find((f) => f.name === "steps");
    const block = steps.blocks.find((b: any) => b.slug === "file");
    const values = (name: string) =>
      block.fields
        .find((f: any) => f.name === name)
        .options.map((o: any) => o.value);
    expect(values("task").sort()).toEqual([...FILE_TASKS].sort());
    expect(values("createFormat")).toEqual([...CREATE_FORMATS]);
    expect(values("readFormat")).toEqual([...READ_FORMATS]);
  });

  it.each(tasks)("makes tasks that end with step1: %j", (step) => {
    const flow = generate({ steps: [file(step)] });
    const own = all(flow.tasks).filter((t) => /^step1(_|$)/.test(t.id));
    expect(own[own.length - 1].id).toBe("step1");
    expect(own[0].id).toBe("step1_request");
    // The next step also gets what this one got.
    expect(own[own.length - 1].from).toMatch(/^\{"input": /);
    expect(FindKestraExpressions({ steps: [file(step)] })).toEqual([]);
    expect(FindUnknownBlocks({ steps: [file(step)] })).toEqual([]);
  });

  it("works inside a step for each item", () => {
    const flow = generate({
      steps: [
        {
          blockType: "forEach",
          name: "e",
          steps: [file({ task: "save", collectionSlug: "files" })],
        },
      ],
    });
    const save = all(flow.tasks).find((t) => /SaveFile$/.test(t.type));
    // One key for each item, and the same one for every attempt.
    expect(save.idempotencyKey).toContain("item.index");
    expect(save.idempotencyKey).not.toContain("attempt");
  });

  describe("only files of this pipeline", () => {
    const steps = [
      { task: "read", readFormat: "text" },
      { task: "save", collectionSlug: "files" },
      { task: "unzip" },
    ];
    it.each([
      "kestra:///mzinga/pipelines/other/executions/r1/a.csv",
      "kestra:///mzinga/pipelines/abcd/executions/r1/a.csv",
      `${FOLDER}../../other/executions/r1/a.csv`,
      `${FOLDER}%2e%2e/other`,
      `${FOLDER}{{secret('X')}}`,
      `${FOLDER}a?b`,
      `${FOLDER}a#b`,
      `${FOLDER}a\\b`,
      `${FOLDER}a b`,
      "file:///etc/passwd",
      "https://example.com/a.csv",
      "",
      42,
      null,
    ])("refuses %j", async (uri) => {
      const bad = { ...one, uri };
      for (const step of steps) {
        expect(await refused(step, { file: bad })).toContain(
          "There is no file of this pipeline in: file",
        );
      }
      expect(await refused({ task: "zip" }, { files: [one, bad] })).toContain(
        "There is no file of this pipeline in: files",
      );
    });

    it("takes the file of the step before, or the chosen one", async () => {
      const read = { task: "read", readFormat: "text" };
      expect(await prepare(read, { file: one })).toEqual(one);
      expect(
        await prepare(
          { ...read, file: "input.file" },
          { input: { file: one } },
        ),
      ).toEqual(one);
      // Only what a file has, and names for what is missing.
      expect(
        await prepare(read, { file: { uri: one.uri, other: "x" } }),
      ).toEqual({ uri: one.uri, name: "file", type: "" });
    });
  });

  it("loads the document of the event, or the chosen one", async () => {
    const load = { task: "load", collectionSlug: "files" };
    expect(await prepare(load, { data: { doc: { id: "d1" } } })).toEqual({
      id: "d1",
    });
    for (const chosen of ["7", 7, { id: 7 }]) {
      expect(await prepare({ ...load, document: "x" }, { x: chosen })).toEqual({
        id: "7",
      });
    }
    expect(await refused(load, {})).toContain("no ID");
    const flow = generate({ steps: [file(load)] });
    expect(task(flow, "step1_call")).toMatchObject({
      url: "http://mzinga-api:3000",
      collection: "files",
      failOnRefusal: false,
      apiKey: "{{ secret('MZINGA_API_KEY') }}",
    });
    // A refusal isn't repeated: a task of its own ends the run.
    expect(task(flow, "step1_check").runIf).toContain("step1_call.error");
  });

  it("saves with a title, or with the chosen fields", async () => {
    const save = { task: "save", collectionSlug: "files" };
    expect(await prepare(save, { file: one })).toEqual({
      uri: one.uri,
      name: "a.csv",
      type: "text/csv",
      id: "",
      data: '{"title":"a.csv"}',
    });
    expect(
      await prepare(
        { ...save, data: '{ "title": t, "isPrivate": true }', document: "doc" },
        { file: one, t: "T", doc: { id: "d1" } },
      ),
    ).toMatchObject({ id: "d1", data: '{"title":"T","isPrivate":true}' });
    expect(await refused({ ...save, data: '"x"' }, { file: one })).toContain(
      "must be an object",
    );
  });

  it.each([
    [undefined, "file.csv"],
    ['"orders"', "orders.csv"],
    ['"Orders.CSV"', "Orders.CSV"],
    ['"../../a/b"', "_.._a_b.csv"],
    ['"..hidden"', "hidden.csv"],
    ['"  "', "file.csv"],
    ["missing", "file.csv"],
    ["12", "12.csv"],
  ])("names a created file: %s", async (fileName, name) => {
    const create = { task: "create", createFormat: "csv", fileName };
    expect(await prepare(create, [{ a: 1 }])).toEqual({
      name,
      content: '[{"a":1}]',
    });
  });

  it("creates each format with its own tasks", async () => {
    const made = (createFormat: string, x = {}) =>
      generate({ steps: [file({ task: "create", createFormat, ...x })] });
    expect(task(made("csv"), "step1_content").separator).toBe(",");
    expect(
      task(made("csv", { separator: "tab" }), "step1_content").separator,
    ).toBe("\t");
    expect(types(made("xlsx"))).toEqual([
      "TransformValue",
      "WriteRows",
      "JsonToIon",
      "IonToExcel",
    ]);
    const parquet = made("parquet");
    expect(task(parquet, "step1_file")).toMatchObject({
      schema: "{{ outputs.step1_content.schema }}",
      nullValues: ["\u0001"],
    });
    expect(types(made("txt"))).toEqual(["TransformValue", "Write"]);
    const text = { task: "create", createFormat: "txt", content: "t" };
    expect(await prepare(text, { t: "è" })).toMatchObject({ content: "è" });
    expect(await prepare(text, { t: 5 })).toMatchObject({ content: "5" });
    expect(await refused(text, {})).toContain("There is no text");
    expect(() => made("exe")).toThrow("Choose the format");
  });

  it("reads each format with its own settings", () => {
    const read = (readFormat: string, x = {}) =>
      generate({ steps: [file({ task: "read", readFormat, ...x })] });
    expect(
      task(
        read("csv", { separator: "semicolon", encoding: "windows-1252" }),
        "step1_records",
      ),
    ).toMatchObject({ fieldSeparator: ";", charset: "windows-1252" });
    expect(task(read("xlsx"), "step1_records")).not.toHaveProperty(
      "sheetsTitle",
    );
    expect(
      task(read("xlsx", { sheet: " Orders " }), "step1_records").sheetsTitle,
    ).toEqual(["Orders"]);
    expect(
      task(read("text", { encoding: "windows-1252" }), "step1_text"),
    ).toMatchObject({ as: "TEXT", charset: "windows-1252" });
    expect(task(read("base64"), "step1_text")).not.toHaveProperty("charset");
    expect(() => read("exe")).toThrow("Choose the format");
  });

  it("zips one file or a list, and refuses nothing at all", async () => {
    const zip = { task: "zip", fileName: '"all"' };
    for (const files of [one, [one], [one, { ...one, name: "b.csv" }]]) {
      const made = await prepare(zip, { files });
      expect(made.name).toBe("all.zip");
      expect(JSON.parse(made.files)).toHaveLength([files].flat().length);
    }
    expect(await refused(zip, {})).toContain("no files for the zip");
    expect(await refused(zip, { files: [] })).toContain("no files for the zip");
  });

  it("converts Markdown only from a text", async () => {
    const step = { task: "markdown", content: "answer" };
    expect(await prepare(step, { answer: "# Hi" })).toEqual({ text: "# Hi" });
    expect(await refused(step, { answer: {} })).toContain("must be a text");
  });

  describe("API calls", () => {
    const request = (step: any, input: unknown) =>
      evaluate(
        task(generate({ steps: [http(step)] }), "step1_request").expression,
        input,
      );
    it("sends a form with files, also lists of them", async () => {
      const step = {
        contentType: "multipart/form-data",
        request:
          '{ "body": { "title": "T", "n": 5, "o": { "a": 1 }, "file": file, "more": [file, file] } }',
      };
      const flow = generate({ steps: [http(step)] });
      expect(task(flow, "step1_call").type).toMatch(/FileRequest$/);
      const made = await request(step, { file: one });
      expect(JSON.stringify(made)).toContain(one.uri);
      const other = {
        ...one,
        uri: "kestra:///mzinga/pipelines/x/executions/a",
      };
      await expect(request(step, { file: other })).rejects.toMatchObject({
        message: expect.stringContaining("no file of this pipeline"),
      });
    });
    it("sends one file as the body", async () => {
      const step = { contentType: "file" };
      const made = await request(step, { file: one });
      expect(JSON.stringify(made)).toContain(one.uri);
    });
    it("keeps an answer as a file", () => {
      const flow = generate({
        steps: [http({ method: "GET", responseFormat: "file" })],
      });
      expect(task(flow, "step1_call")).toMatchObject({ saveAnswer: true });
    });
    it("doesn't read all pages of files", () => {
      for (const x of [
        { responseFormat: "file" },
        { contentType: "file" },
        { contentType: "multipart/form-data" },
      ]) {
        expect(
          FindPageProblems({
            steps: [http({ ...x, pages: { type: "link" } })],
          }),
        ).toHaveLength(1);
      }
    });
  });

  // JSONata evaluates an object once for each item of a list it starts from.
  it.each([
    [[{ n: 1 }], "1"],
    [[{ n: 1 }, { n: 2 }], "1,2"],
  ])("sends one body when the step before gives the list %j", async (l, t) => {
    const request =
      '{ "body": { "all": $join($map($, function($i) { $string($i.n) }), ",") }, "headers": { "x-a": "b" } }';
    for (const flow of [
      generate({ steps: [http({ request })] }),
      generate({ publications: [http({ request })] }),
    ]) {
      const found =
        task(flow, "step1_request") || task(flow, "publish1_request");
      const made = await evaluate(found.expression, l);
      const body =
        typeof made.body === "string" ? JSON.parse(made.body) : made.body;
      expect(body).toEqual({ all: t });
    }
  });

  it("attaches files to an email, with names of their own", async () => {
    const flow = generate({ publications: [mail({ attachments: "files" })] });
    const { expression } = task(flow, "publish1_message");
    const made = await evaluate(expression, {
      files: [one, { ...one, name: "A.csv" }, { uri: one.uri, name: "{{x}}" }],
    });
    expect(JSON.parse(made.attachments)).toEqual([
      { name: "1-a.csv", uri: one.uri, contentType: "text/csv" },
      { name: "2-A.csv", uri: one.uri, contentType: "text/csv" },
      {
        name: "__x__",
        uri: one.uri,
        contentType: "application/octet-stream",
      },
    ]);
    const none = await evaluate(expression, {});
    expect(none.attachments).toBe("[]");
    expect(JSON.stringify(generate({ publications: [mail()] }))).not.toContain(
      "attachments",
    );
  });

  it("counts a saved file as something that the pipeline does", () => {
    const check = (step: any) => ValidatePublications([], [step]);
    expect(check(file({ task: "save" }))).toBe(true);
    expect(
      check({ blockType: "forEach", steps: [file({ task: "save" })] }),
    ).toBe(true);
    expect(check(file({ task: "read" }))).toMatch("saves a file");
  });

  it("keeps administration collections for admins, also in steps", () => {
    const users = file({ task: "load", collectionSlug: "users" });
    expect(UsesAdministrationCollection({ steps: [users] })).toBe(true);
    expect(
      UsesAdministrationCollection({
        steps: [{ blockType: "forEach", steps: [users] }],
      }),
    ).toBe(true);
    expect(
      UsesAdministrationCollection({
        steps: [file({ task: "load", collectionSlug: "files" })],
      }),
    ).toBe(false);
  });

  it("needs a collection with files only to load and save", () => {
    const steps = (Pipelines.fields as any[])
      .flatMap((f) => [f, ...(f.tabs || []).flatMap((t: any) => t.fields)])
      .find((f) => f.name === "steps");
    const { validate } = steps.blocks
      .find((b: any) => b.slug === "file")
      .fields.find((f: any) => f.name === "collectionSlug");
    const args = (task: string) => ({
      siblingData: { task },
      user: { roles: ["admin"] },
      payload: {
        collections: {
          files: { config: { slug: "files", upload: {} } },
          stories: { config: { slug: "stories" } },
        },
      },
    });
    expect(validate("files", args("load"))).toBe(true);
    expect(validate("stories", args("save"))).toMatch("has no files");
    expect(validate("", args("load"))).not.toBe(true);
    expect(validate("", args("zip"))).toBe(true);
  });

  it("is titled in the form as every other step", () => {
    const { steps }: any = CheckDefinition({
      data: { steps: [file({ task: "zip", name: "Pack" })] },
    } as any);
    expect(steps[0].blockName).toBe("Pack");
  });
});
