import jsonata from "jsonata";
import {
  Dialect,
  ReadSql,
  SplitSql,
  SqlLiteral,
  SqlProblem,
} from "../../../src/pipelines/Sql";

const tables = (sql: string, dialect: Dialect = "athena") =>
  ReadSql(sql, dialect).tables.map((t) => t.join("."));

describe("SQL of a data lake step", () => {
  it("finds where the values go", () => {
    expect(
      SplitSql(
        "SELECT a::text, ':no', m[:k] FROM t -- :no\nWHERE x = :x AND y IN :ys;",
        "athena",
      ),
    ).toEqual([
      "SELECT a::text, ':no', m[",
      { value: "k" },
      "] FROM t -- :no\nWHERE x = ",
      { value: "x" },
      " AND y IN ",
      { value: "ys" },
    ]);
    expect(SplitSql("SELECT col:field FROM t", "athena")).toHaveLength(1);
  });

  it.each([
    ["SELECT * FROM a.b", ["a.b"]],
    ["SELECT * FROM a.b x JOIN c.d y ON x.i = y.i, e.f", ["a.b", "c.d", "e.f"]],
    ["SELECT * FROM a.b x JOIN c.d USING (id), e.f", ["a.b", "c.d", "e.f"]],
    ["SELECT * FROM (a.b JOIN c.d ON 1=1)", ["a.b", "c.d"]],
    ["SELECT * FROM (SELECT x.y, z.w FROM a.b) q WHERE q.x = 1", ["a.b"]],
    ["WITH t AS (SELECT * FROM a.b) SELECT t.x FROM t", ["a.b"]],
    [
      "SELECT x.y FROM a.b x WHERE x.z IN (SELECT i.j FROM c.d i)",
      ["a.b", "c.d"],
    ],
    [
      "SELECT EXTRACT(year FROM x.ts), x.a IS NOT DISTINCT FROM x.b FROM a.b x",
      ["a.b"],
    ],
    ["SELECT 1 FROM a.b UNION ALL SELECT x.y FROM c.d x", ["a.b", "c.d"]],
    ['SELECT * FROM "a"."b$partitions"', ["a.b$partitions"]],
    ["SELECT * FROM t, UNNEST(t.items) AS i", []],
    ["SELECT * FROM a.b t, t.items", ["a.b"]],
    ["WITH x AS (TABLE a.b) SELECT * FROM x", ["a.b"]],
    ["SELECT (SELECT max(v) FROM a.b)", ["a.b"]],
    ["SELECT coalesce((SELECT v FROM a.b), 1)", ["a.b"]],
    ["SELECT array(SELECT v FROM a.b)", ["a.b"]],
    ["SELECT * FROM a . /* x */ b", ["a.b"]],
    ["INSERT INTO a.b (x) SELECT y FROM c.d", ["a.b", "c.d"]],
    ["DELETE FROM a.b WHERE x = 1", ["a.b"]],
    ["UPDATE a.b SET x = (SELECT 1 FROM c.d)", ["a.b", "c.d"]],
    [
      "MERGE INTO a.b t USING c.d s ON t.i = s.i WHEN MATCHED THEN UPDATE SET x = s.x WHEN NOT MATCHED THEN INSERT (x) VALUES (s.x)",
      ["a.b", "c.d"],
    ],
  ])("finds the tables of %s", (sql, expected) => {
    expect(tables(sql)).toEqual(expected);
  });

  it("reads BigQuery's names", () => {
    expect(
      tables(
        "SELECT * FROM `my-project.sales.orders`, my-project.sales.items i",
        "bigquery",
      ),
    ).toEqual(["my-project.sales.orders", "my-project.sales.items"]);
  });

  it("knows what changes data", () => {
    const changes = (sql: string) => ReadSql(sql, "maxcompute").changes;
    expect(changes("SELECT 'DELETE', t.update FROM t")).toBe(false);
    expect(changes("WITH a AS (SELECT 1) INSERT INTO t SELECT * FROM a")).toBe(
      true,
    );
    expect(changes("INSERT OVERWRITE TABLE t SELECT 1")).toBe(true);
  });

  it.each([
    ["DROP TABLE a.b", /Start with SELECT/],
    ["CALL p()", /Start with SELECT/],
    ["EXPORT DATA OPTIONS() AS SELECT 1", /Start with SELECT/],
    ["SELECT 1; DROP TABLE x", /one statement/],
    ["SELECT 'a\\' OR :x", /backslash/],
    ["SELECT 'a", /no end/],
    ["SELECT (1", /no end/],
    ["SELECT 1)", /no beginning/],
    ["SELECT 1 /* x", /no end/],
    ["SELECT * FROM :t", /can't be the name of a table/],
    [
      "SELECT * FROM EXTERNAL_QUERY('c', 'SELECT 1')",
      /can't be used as a table/,
    ],
    [
      "SELECT * FROM TABLE(x.system.query(query => 'DROP'))",
      /can't be used as a table/,
    ],
    ["INSERT INTO t SELECT * FROM EXTERNAL_QUERY('c', 'x')", /as a table/],
    ["MERGE INTO t USING f(1) s ON 1=1 WHEN MATCHED THEN DELETE", /as a table/],
    ["INSERT INTO t SELECT * FROM a, f(1)", /as a table/],
    [" ;", /empty/],
  ])("refuses %s", (sql, message) => {
    expect(() => ReadSql(sql, "athena")).toThrow(message);
  });

  it("keeps to the credential", () => {
    const check = (sql: string, dialect: Dialect = "athena", more = {}) =>
      SqlProblem(sql, dialect, {
        scopes: ["sales"],
        mayChange: false,
        project: "p1",
        ...more,
      });
    expect(check("SELECT * FROM Sales.orders o, items")).toBeNull();
    expect(check("SELECT * FROM hr.people")).toMatch(
      /doesn't allow hr\. It allows: sales/,
    );
    expect(check("SELECT * FROM other.sales.orders")).toMatch(/other\.sales/);
    // An alias that comes later doesn't make another database one of ours.
    expect(check("SELECT * FROM hr.people, sales.orders AS hr")).toMatch(/hr/);
    expect(check("DELETE FROM sales.orders")).toMatch(/only for reading/);
    expect(
      check("DELETE FROM sales.orders", "athena", { mayChange: true }),
    ).toBeNull();
    expect(check("SELECT * FROM p1.sales.orders", "bigquery")).toBeNull();
    expect(check("SELECT * FROM p2.sales.orders", "bigquery")).toMatch(/p2/);
    expect(check("SELECT * FROM SALES.orders", "bigquery")).toMatch(/SALES/);
    expect(
      check("SELECT * FROM sales.INFORMATION_SCHEMA.TABLES", "bigquery"),
    ).toBeNull();
    expect(
      check("SELECT * FROM INFORMATION_SCHEMA.SCHEMATA", "bigquery"),
    ).toMatch(/doesn't allow/);
    expect(check(undefined)).toMatch(/empty/);
  });

  describe("writes values", () => {
    const write = (v: unknown, dialect: Dialect = "athena") =>
      jsonata(`(${SqlLiteral(dialect)} $literal(v, ":x"))`).evaluate({ v });
    it.each([
      ["IT-01 a@example.com", "'IT-01 a@example.com'"],
      ["2026-12-28T10:00:00Z", "'2026-12-28T10:00:00Z'"],
      ["", "''"],
      [12.5, "12.5"],
      [-3, "-3"],
      [true, "TRUE"],
      [null, "NULL"],
      [["a", 1], "('a', 1)"],
      [["a"], "('a')"],
      [[], "(NULL)"],
    ])("%j", async (value, expected) => {
      expect(await write(value)).toBe(expected);
    });
    it.each([
      "' OR 1=1 --",
      "a--b",
      "a'b",
      "a\\",
      "a\nb",
      "a;b",
      "{{ x }}",
      "a`b",
      "$(x)",
      "x".repeat(201),
    ])("keeps %j out of the SQL", async (value) => {
      for (const dialect of [
        "bigquery",
        "athena",
        "maxcompute",
        "databricks",
        "trino",
        "fabric",
      ] as const) {
        const sql = (await write(value, dialect)) as string;
        const inside = /'([^']*)'/.exec(sql)?.[1] || "";
        expect(inside).toMatch(/^[A-Za-z0-9+/=]+$/);
        expect(Buffer.from(inside, "base64").toString()).toBe(value);
        expect(sql.split("'")).toHaveLength(3);
      }
    });
    it("refuses objects and what isn't there", async () => {
      await expect(write({ a: 1 })).rejects.toMatchObject({
        message: expect.stringMatching(/must be a text/),
      });
      await expect(write([[1]])).rejects.toMatchObject({
        message: expect.stringMatching(/must be a text/),
      });
      await expect(write(undefined)).rejects.toMatchObject({
        message: expect.stringMatching(/no value for :x/),
      });
    });
  });
});
