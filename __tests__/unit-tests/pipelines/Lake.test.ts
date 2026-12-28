import { describe, expect, it } from "@jest/globals";
import jsonata from "jsonata";
import {
  CleanCredential,
  CredentialMismatch,
  FitsUse,
  ValidateBuckets,
  ValidateQueryResults,
} from "../../../src/pipelines/CredentialModel";
import { GenerateFlow } from "../../../src/pipelines/FlowGenerator";
import {
  FindUnknownBlocks,
  ValidatePublications,
} from "../../../src/pipelines/PipelineModel";

const google = {
  name: "g",
  type: "google",
  projectId: "my-project",
  clientEmail: "a@my-project.iam.gserviceaccount.com",
  datasets: ["sales", "other-project.shared"],
  lakeAccess: "change",
  queryGigabytes: 2.5,
};
const aws = {
  name: "aws",
  type: "aws",
  accessKeyId: "AKIDX",
  region: "eu-west-1",
  datasets: ["sales"],
  lakeAccess: "change",
  queryResults: "s3://results/athena/",
};
const alibaba = {
  name: "ali",
  type: "alibaba",
  accessKeyId: "AKIDX",
  region: "eu-central-1",
  datasets: ["sales"],
  lakeAccess: "change",
};
const credentials = new Map<string, any>(
  [google, aws, alibaba].map((c) => [c.name, c]),
);
const FILE = {
  uri: "kestra:///mzinga/pipelines/abc/executions/r1/a.csv",
  name: "a.csv",
};
const QUERY = "SELECT * FROM orders WHERE country = :country AND id IN :ids";

const lake = (x: any): any => ({
  blockType: "lake",
  name: "l",
  credential: "aws",
  database: "sales",
  task: "query",
  ...x,
});
const generate = (step: any): any =>
  GenerateFlow(
    {
      id: "abc",
      name: "Test",
      enabled: true,
      trigger: { type: "schedule", schedule: "0 7 * * *" },
      steps: [lake(step)],
      publications: [],
    } as any,
    credentials,
    { mzingaUrl: "http://mzinga-api:3000" },
  );
const all = (tasks: any[]): any[] =>
  (tasks || []).flatMap((t) => [t, ...all(t.tasks)]);
const task = (step: any, id: string) =>
  all(generate(step).tasks).find((t) => t.id === id);
const request = async (step: any, input: unknown) => {
  const value = await jsonata(task(step, "step1_request").expression).evaluate(
    input,
  );
  return typeof value === "string"
    ? JSON.parse(value)
    : JSON.parse(JSON.stringify(value));
};

describe("a query in a data lake", () => {
  it.each([
    ["g", "SAFE_CONVERT_BYTES_TO_STRING(FROM_BASE64('TydIYXJh'))"],
    ["aws", "from_utf8(from_base64('TydIYXJh'))"],
    ["ali", "CAST(UNBASE64('TydIYXJh') AS STRING)"],
  ])("%s: writes values so that they stay values", async (credential, text) => {
    expect(
      await request(
        { credential, sql: QUERY },
        { country: "O'Hara", ids: [1, 2] },
      ),
    ).toEqual({
      sql: `SELECT * FROM orders WHERE country = ${text} AND id IN (1, 2)`,
    });
  });

  it("takes the values from the expression, and stops without one", async () => {
    const step = { sql: QUERY, values: '{ "country": c, "ids": list.id }' };
    expect(
      (await request(step, { c: "IT", list: [{ id: 7 }, { id: 8 }] })).sql,
    ).toBe("SELECT * FROM orders WHERE country = 'IT' AND id IN (7, 8)");
    await expect(request(step, { c: "IT" })).rejects.toMatchObject({
      message: expect.stringContaining("no value for :ids"),
    });
  });

  it("limits the cost and the time, and keeps secrets out", () => {
    const call = task({ credential: "g", sql: "SELECT 1" }, "step1_call");
    expect(call).toMatchObject({
      projectId: "my-project",
      defaultDataset: "my-project.sales",
      maximumBytesBilled: 2_500_000_000,
      fetchType: "STORE",
      timeout: "PT30M",
    });
    expect(call.serviceAccount).toMatch(/^\{\{ secret\('[A-Z_]+'\) \}\}$/);
    expect(task({ sql: "SELECT 1" }, "step1_call")).toMatchObject({
      database: "sales",
      outputLocation: "s3://results/athena/",
    });
    expect(
      task({ credential: "ali", sql: "SELECT 1" }, "step1_call"),
    ).toMatchObject({ project: "sales" });
  });

  it("never makes a change twice", () => {
    expect(task({ sql: "SELECT 1" }, "step1_call").retry).toBeDefined();
    for (const credential of ["g", "aws", "ali"]) {
      const step = { credential, sql: "DELETE FROM orders WHERE id = :id" };
      expect(task(step, "step1_call").retry).toBeUndefined();
      expect(task(step, "step1_lines")).toBeUndefined();
    }
    expect(
      task({ task: "load", table: "t", credential: "ali" }, "step1_call").retry,
    ).toBeUndefined();
  });

  it("gives a list with a limit, or a file without one", () => {
    expect(task({ sql: "SELECT 1" }, "step1_check").runIf).toContain("> 1000");
    const file = { sql: "SELECT 1", result: "csv" };
    expect(task(file, "step1_check")).toBeUndefined();
    expect(task(file, "step1_file")).toMatchObject({ header: true });
  });
});

describe("rows into a data lake", () => {
  const load = (x: any) => ({ task: "load", table: "orders", ...x });

  it("BigQuery gets them as lines", async () => {
    const step = load({ credential: "g" });
    expect(await request(step, [{ a: 1 }, { a: "x\ny" }])).toEqual({
      count: 2,
      content: '{"a":1}\n{"a":"x\\ny"}',
    });
    expect(task(step, "step1_call")).toMatchObject({
      destinationTable: "my-project.sales.orders",
      format: "JSON",
      createDisposition: "CREATE_NEVER",
      writeDisposition: "WRITE_APPEND",
    });
    expect(task({ ...step, replace: true }, "step1_call")).toMatchObject({
      writeDisposition: "WRITE_TRUNCATE",
    });
  });

  it("BigQuery takes a file of this pipeline only", async () => {
    const step = load({ credential: "g", source: "file" });
    expect(await request(step, { file: FILE })).toMatchObject(FILE);
    await expect(
      request(step, { file: { ...FILE, uri: "kestra:///other/x.csv" } }),
    ).rejects.toBeDefined();
  });

  it("the others get an INSERT with all the columns", async () => {
    expect(await request(load({}), [{ a: 1 }, { b: "it's", a: null }])).toEqual(
      {
        count: 2,
        sql: `INSERT INTO "sales"."orders" ("a", "b") VALUES (1, NULL), (NULL, from_utf8(from_base64('aXQncw==')))`,
      },
    );
    expect((await request(load({ credential: "ali" }), { a: true })).sql).toBe(
      "INSERT INTO `sales`.`orders` (`a`) VALUES (TRUE)",
    );
  });

  it("does nothing without rows, and refuses wrong ones", async () => {
    expect(await request(load({}), [])).toMatchObject({ count: 0 });
    for (const [rows, message] of [
      [[1], "must be an object"],
      [[{ 'a") VALUES (1) --': 1 }], "Not the name of a column"],
      [Array(1001).fill({ a: 1 }), "at most 1,000"],
      [[{ a: { b: 1 } }], "the column a must be"],
      [Array(3).fill({ a: "'".repeat(70_000) }), "too much for one step"],
    ] as const) {
      await expect(request(load({}), rows)).rejects.toMatchObject({
        message: expect.stringContaining(message),
      });
    }
  });
});

describe("the credential of a data lake", () => {
  const mismatch = (x: any, change = {}) => {
    const step = lake(x);
    return CredentialMismatch(
      { field: "f", name: step.credential, kind: "lake", lake: step },
      { ...credentials.get(step.credential), ...change },
    );
  };

  it("limits the names and the changes", () => {
    expect(mismatch({ sql: "SELECT * FROM a" })).toBeNull();
    expect(mismatch({ sql: "SELECT * FROM hr.a" })).toContain("hr");
    expect(mismatch({ sql: "SELECT 1", database: "hr" })).toContain("hr");
    expect(mismatch({ task: "load", table: "t" })).toBeNull();
    for (const step of [
      { task: "load", table: "t" },
      { sql: "DELETE FROM a" },
    ]) {
      expect(mismatch(step, { lakeAccess: "read" })).toContain("reading");
      expect(mismatch(step, { lakeAccess: null })).toContain("reading");
    }
    expect(mismatch({ sql: "SELECT 1" }, { datasets: [] })).toContain(
      "no data",
    );
    expect(mismatch({ sql: "SELECT 1" }, { queryResults: null })).toContain(
      "Athena",
    );
    expect(mismatch({ task: "load", table: "t", replace: true })).toContain(
      "Only BigQuery",
    );
  });

  it("knows the project of BigQuery", () => {
    const g = { credential: "g" };
    expect(
      mismatch({ ...g, sql: "SELECT * FROM `my-project.sales.a`" }),
    ).toBeNull();
    expect(
      mismatch({ ...g, sql: "SELECT * FROM `other-project.shared.a`" }),
    ).toBeNull();
    expect(
      mismatch({ ...g, sql: "SELECT * FROM `other-project.sales.a`" }),
    ).toContain("other-project.sales");
  });

  it("is one of the three clouds", () => {
    expect(
      ["aws", "google", "alibaba", "azure-storage", "ai", "constructor"].map(
        (type) => FitsUse(type, "lake"),
      ),
    ).toEqual([true, true, true, false, false, false]);
  });

  it("needs a place for Athena's results, and buckets or datasets", () => {
    expect(ValidateQueryResults("s3://a-bucket/x/")).toBe(true);
    for (const bad of [
      "s3://a-bucket/x",
      "https://a/",
      "",
      "s3://a-b/../",
      1,
    ]) {
      expect(ValidateQueryResults(bad)).not.toBe(true);
    }
    expect(ValidateBuckets([], { type: "alibaba", datasets: ["a"] })).toBe(
      true,
    );
    expect(ValidateBuckets([], { type: "alibaba" })).not.toBe(true);
    expect(CleanCredential({ ...aws, queryGigabytes: 3 } as any)).toMatchObject(
      {
        queryGigabytes: null,
      },
    );
  });
});

it("a step that changes a data lake is enough for a pipeline", () => {
  const valid = (step: any) => ValidatePublications([], [lake(step)]);
  expect(valid({ sql: "SELECT 1" })).not.toBe(true);
  expect(valid({ sql: "DELETE FROM a" })).toBe(true);
  expect(valid({ task: "load", table: "t" })).toBe(true);
  expect(FindUnknownBlocks({ steps: [lake({})] })).toEqual([]);
});
