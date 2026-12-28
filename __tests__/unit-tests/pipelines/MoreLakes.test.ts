import { describe, expect, it } from "@jest/globals";
import jsonata from "jsonata";
import {
  ChangedDestinations,
  CredentialMismatch,
  NewInternalServers,
  TakeSecrets,
  ValidateDatabricksServer,
  ValidateGuid,
  ValidateHttpPath,
  ValidateLakeScopes,
  ValidateSqlEndpoint,
} from "../../../src/pipelines/CredentialModel";
import { GenerateFlow } from "../../../src/pipelines/FlowGenerator";
import { SqlProblem } from "../../../src/pipelines/Sql";

const GUID = "12345678-90ab-cdef-1234-567890abcdef";
const databricks = {
  name: "dbx",
  type: "databricks",
  host: "adb-1.7.azuredatabricks.net",
  httpPath: "/sql/1.0/warehouses/abc",
  datasets: ["main.sales"],
  lakeAccess: "change",
};
const fabric = {
  name: "fab",
  type: "fabric",
  tenantId: GUID,
  clientId: GUID,
  sqlEndpointId: "abcdef-ghijk",
  warehouseId: GUID,
  datasets: ["sales"],
  lakeAccess: "change",
};
const trino = {
  name: "tri",
  type: "trino",
  host: "trino.example.com",
  port: 443,
  tls: true,
  username: "mzinga",
  datasets: ["lake.sales"],
  lakeAccess: "change",
  storedSecrets: ["password"],
};
const credentials = new Map<string, any>(
  [databricks, fabric, trino].map((c) => [c.name, c]),
);
const DATABASE: Record<string, string> = {
  dbx: "main.sales",
  fab: "sales",
  tri: "lake.sales",
};
const lake = (credential: string, x: any): any => ({
  blockType: "lake",
  name: "l",
  credential,
  database: DATABASE[credential],
  task: "query",
  ...x,
});
const task = (step: any, id: string, creds = credentials) => {
  const flow: any = GenerateFlow(
    {
      id: "abc",
      name: "Test",
      enabled: true,
      trigger: { type: "schedule", schedule: "0 7 * * *" },
      steps: [step],
      publications: [],
    } as any,
    creds,
    { mzingaUrl: "http://mzinga-api:3000" },
  );
  const all = (tasks: any[]): any[] =>
    (tasks || []).flatMap((t) => [t, ...all(t.tasks)]);
  return all(flow.tasks).find((t) => t.id === id);
};
const sqlOf = async (step: any, input: unknown) => {
  const value: any = await jsonata(
    task(step, "step1_request").expression,
  ).evaluate(input);
  return (typeof value === "string" ? JSON.parse(value) : value).sql;
};
const mismatch = (step: any, change = {}) =>
  CredentialMismatch(
    { field: "f", name: step.credential, kind: "lake", lake: step },
    { ...credentials.get(step.credential), ...change },
  );

describe("Databricks, Fabric and Trino", () => {
  it.each([
    ["dbx", "CAST(UNBASE64('TydIYXJh') AS STRING)", "TRUE"],
    ["fab", "CAST(BASE64_DECODE('TydIYXJh') AS VARCHAR(MAX))", "1"],
    ["tri", "from_utf8(from_base64('TydIYXJh'))", "TRUE"],
  ])("%s: writes values as its SQL needs them", async (name, text, yes) => {
    const sql = "SELECT * FROM sales.a WHERE b = :b AND c = :c";
    expect(await sqlOf(lake(name, { sql }), { b: "O'Hara", c: true })).toBe(
      `SELECT * FROM sales.a WHERE b = ${text} AND c = ${yes}`,
    );
  });

  it("loads rows into the table with its whole name", async () => {
    const load = { task: "load", table: "orders" };
    expect(await sqlOf(lake("dbx", load), [{ a: 1 }])).toBe(
      "INSERT INTO `main`.`sales`.`orders` (`a`) VALUES (1)",
    );
    expect(await sqlOf(lake("fab", load), [{ a: 1 }])).toBe(
      'INSERT INTO "sales"."orders" ("a") VALUES (1)',
    );
    expect(await sqlOf(lake("tri", load), [{ a: 1 }])).toBe(
      'INSERT INTO "lake"."sales"."orders" ("a") VALUES (1)',
    );
  });

  it("connects with the credential, whose secrets stay out", () => {
    const sql = "SELECT 1 AS x";
    expect(task(lake("dbx", { sql }), "step1_call")).toMatchObject({
      host: "adb-1.7.azuredatabricks.net",
      catalog: "main",
      schema: "sales",
      accessToken: "{{ secret('TOKEN_DBX') }}",
    });
    expect(task(lake("fab", { sql }), "step1_call")).toMatchObject({
      warehouseId: GUID,
      clientSecret: "{{ secret('CLIENTSECRET_FAB') }}",
    });
    expect(task(lake("tri", { sql }), "step1_call")).toMatchObject({
      url: "jdbc:trino://trino.example.com:443",
      ssl: true,
      catalog: "lake",
      schema: "sales",
      password: "{{ secret('PASSWORD_TRI') }}",
    });
    const open = new Map([["tri", { ...trino, storedSecrets: [] } as any]]);
    expect(
      task(lake("tri", { sql }), "step1_call", open).password,
    ).toBeUndefined();
  });

  it("knows catalogs", () => {
    for (const name of ["dbx", "tri"]) {
      const catalog = DATABASE[name].split(".")[0];
      const check = (sql: string) => mismatch(lake(name, { sql }));
      expect(check("SELECT * FROM a")).toBeNull();
      expect(check("SELECT * FROM sales.a")).toBeNull();
      expect(check(`SELECT * FROM ${catalog}.sales.a`)).toBeNull();
      expect(check("SELECT * FROM hr.a")).toContain("doesn't allow hr");
      expect(check("SELECT * FROM other.sales.a")).toContain("other.sales");
      expect(mismatch(lake(name, { sql: "SELECT 1", database: "sales" }))).toBe(
        "Write the catalog and the schema, e.g. main.sales.",
      );
    }
    expect(
      mismatch(lake("fab", { sql: "SELECT 1", database: "a.sales" })),
    ).toContain("without a dot");
  });

  it("Databricks doesn't read files as tables", () => {
    for (const from of ["delta.`s3://x/y`", "read_files('s3://x')"]) {
      expect(
        mismatch(lake("dbx", { sql: `SELECT * FROM ${from}` })),
      ).not.toBeNull();
    }
  });
});

describe("T-SQL", () => {
  const check = (sql: string, scopes = ["sales"], mayChange = true) =>
    SqlProblem(sql, "fabric", { scopes, mayChange });

  it("lets statements of one kind through", () => {
    for (const sql of [
      "SELECT TOP (10) o.[id], [order date] FROM sales.orders AS o WHERE o.x = CASE WHEN 1 = 1 THEN 2 END",
      'SELECT * FROM [sales].[orders] AS "o" ORDER BY id OFFSET 0 ROWS',
      "WITH a AS (SELECT * FROM sales.b) SELECT * FROM a",
      "UPDATE o SET o.x = :x FROM sales.orders AS o",
      "INSERT INTO sales.a (b) SELECT b FROM sales.c",
      "MERGE INTO sales.a AS t USING sales.b AS s ON t.id = s.id WHEN MATCHED THEN UPDATE SET t.x = s.x",
      "SELECT t.[drop], t.use FROM sales.t AS t",
    ]) {
      expect([sql, check(sql)]).toEqual([sql, null]);
    }
  });

  it("refuses a second statement without a ;", () => {
    for (const sql of [
      "SELECT 1 DROP TABLE sales.a",
      "SELECT 1 EXEC sp_who",
      "SELECT 1 execute('x')",
      "SELECT 1 TRUNCATE TABLE sales.a",
      "SELECT 1 COPY INTO sales.a FROM 'https://x'",
      "SELECT 1 SET LOCK_TIMEOUT 1",
      "SELECT 1 USE other",
      "SELECT 1 GRANT SELECT ON sales.a TO x",
      "SELECT 1 CREATE TABLE sales.x (a int)",
      "SELECT 1 IF 1 = 1 SELECT 2",
      "SELECT * INTO sales.x FROM sales.a",
    ]) {
      expect([sql, check(sql)]).toEqual([sql, expect.any(String)]);
    }
    expect(check("SELECT 1 DELETE FROM sales.a", ["sales"], false)).toContain(
      "only for reading",
    );
    expect(check("SELECT 1 SELECT * FROM hr.pay")).toContain("hr");
  });

  it("wants the schema, unless dbo is allowed", () => {
    expect(check("SELECT * FROM pay")).toContain("sales.pay");
    expect(check("SELECT * FROM pay AS pay")).toContain("sales.pay");
    expect(check("SELECT * FROM pay", ["dbo"])).toBeNull();
    expect(check("SELECT * FROM sales.a, pay")).toContain("sales.pay");
    expect(check("SELECT * FROM INFORMATION_SCHEMA.TABLES")).not.toBeNull();
    expect(check("SELECT * FROM sys.tables")).not.toBeNull();
    expect(check("SELECT * FROM OPENROWSET(BULK 'x')")).not.toBeNull();
  });
});

describe("credentials for them", () => {
  it("take only their own servers and IDs", () => {
    for (const good of [
      "adb-1234567890.7.azuredatabricks.net",
      "dbc-a1b2-c3.cloud.databricks.com",
      "1234567890.1.gcp.databricks.com",
    ]) {
      expect(ValidateDatabricksServer(good)).toBe(true);
    }
    for (const bad of [
      "example.com",
      "azuredatabricks.net.example.com",
      "x.azuredatabricks.net/a",
      "https://x.azuredatabricks.net",
      "x.azuredatabricks.net;a=b",
      "evildatabricks.com",
    ]) {
      expect(ValidateDatabricksServer(bad)).not.toBe(true);
    }
    expect(ValidateHttpPath("/sql/1.0/warehouses/abc")).toBe(true);
    expect(ValidateHttpPath("/sql/x;AuthMech=1")).not.toBe(true);
    expect(ValidateGuid(GUID)).toBe(true);
    expect(ValidateGuid("a")).not.toBe(true);
    expect(ValidateSqlEndpoint("abc123-def456")).toBe(true);
    expect(ValidateSqlEndpoint("abc.example.com")).not.toBe(true);
  });

  it("name schemas in the right form", () => {
    expect(ValidateLakeScopes(["main.sales"], "databricks")).toBe(true);
    expect(ValidateLakeScopes(["sales"], "trino")).not.toBe(true);
    expect(ValidateLakeScopes([], "fabric")).not.toBe(true);
    expect(ValidateLakeScopes(["dbo"], "fabric")).toBe(true);
    expect(ValidateLakeScopes([], "google")).toBe(true);
  });

  it("ask for the secret again when it would go elsewhere", () => {
    expect(ChangedDestinations({ host: "x" }, trino as any)).toEqual(["host"]);
    expect(ChangedDestinations({ tenantId: "x" }, fabric as any)).toEqual([
      "tenantId",
    ]);
    expect(
      NewInternalServers({ type: "trino", host: "trino.svc" } as any),
    ).toEqual(["host"]);
  });

  it("need their secret, except Trino", () => {
    const problems = (type: string) =>
      TakeSecrets({ name: "x", type }, undefined).problems.length;
    expect(["databricks", "fabric", "trino"].map(problems)).toEqual([1, 1, 0]);
  });
});
