import { CredentialDoc, SecretName } from "./CredentialModel";
import { OneFile } from "./FileTasks";
import { asText, jsonata, Task, text, TYPE } from "./FlowTasks";
import { LAKE_TASKS, MAX_FOUND, PipelineLake } from "./PipelineModel";
import { Dialect, ReadSql, SplitSql, SqlLiteral } from "./Sql";
import {
  alibabaConnection,
  awsConnection,
  googleConnection,
  STORAGE_RETRY,
} from "./StorageTasks";

/** Queries of data lakes can take long; without a limit they hold a worker. */
const LAKE_TIMEOUT = "PT30M";
/** Athena takes 262,144 bytes. A text in Base64 has one byte for each character. */
const MAX_INSERT = 250_000;

type Lake = {
  dialect: Dialect;
  /** A task that runs the SQL and stores the rows. */
  query: (sql: string) => Record<string, unknown>;
  quote: string;
  /** For SQL that gives no rows; Athena and Databricks have no such setting. */
  noRows: Record<string, unknown>;
};
const NO_ROWS = { fetchType: "NONE" };

const secret = (credential: CredentialDoc, field: string) =>
  `{{ secret('${SecretName(credential.name, field)}') }}`;

const LAKES: Record<
  string,
  (credential: CredentialDoc, database: string) => Lake
> = {
  google: (credential, database) => ({
    dialect: "bigquery",
    noRows: NO_ROWS,
    quote: "`",
    query: (sql) => ({
      type: TYPE.bigquery,
      ...googleConnection(credential),
      sql,
      // With the project in front, Kestra takes all of it for the name.
      defaultDataset: database,
      fetchType: "STORE",
      ...(credential.queryGigabytes
        ? {
            maximumBytesBilled: Math.round(
              Number(credential.queryGigabytes) * 1e9,
            ),
          }
        : {}),
    }),
  }),
  aws: (credential, database) => ({
    dialect: "athena",
    noRows: {},
    quote: '"',
    query: (sql) => ({
      type: TYPE.athena,
      ...awsConnection(credential),
      query: sql,
      database,
      outputLocation: credential.queryResults,
      fetchType: "STORE",
    }),
  }),
  alibaba: (credential, database) => ({
    dialect: "maxcompute",
    noRows: NO_ROWS,
    quote: "`",
    query: (sql) => ({
      type: TYPE.maxcompute,
      ...alibabaConnection(credential),
      project: database,
      sql,
      fetchType: "STORE",
    }),
  }),
  databricks: (credential, database) => ({
    dialect: "databricks",
    noRows: {},
    quote: "`",
    query: (sql) => ({
      type: TYPE.databricks,
      host: credential.host,
      httpPath: credential.httpPath,
      accessToken: secret(credential, "token"),
      catalog: database.split(".")[0],
      schema: database.split(".")[1],
      timeZoneId: "UTC",
      sql,
    }),
  }),
  fabric: (credential) => ({
    dialect: "fabric",
    noRows: NO_ROWS,
    quote: '"',
    query: (sql) => ({
      type: TYPE.fabric,
      tenantId: credential.tenantId,
      clientId: credential.clientId,
      clientSecret: secret(credential, "clientSecret"),
      sqlEndpointId: credential.sqlEndpointId,
      warehouseId: credential.warehouseId,
      sql,
      fetchType: "STORE",
    }),
  }),
  trino: (credential, database) => ({
    dialect: "trino",
    noRows: NO_ROWS,
    quote: '"',
    query: (sql) => ({
      type: TYPE.trino,
      url: `jdbc:trino://${credential.host}:${credential.port}`,
      ssl: Boolean(credential.tls),
      username: credential.username,
      ...(credential.storedSecrets?.includes("password")
        ? { password: secret(credential, "password") }
        : {}),
      catalog: database.split(".")[0],
      schema: database.split(".")[1],
      timeZoneId: "UTC",
      sql,
      fetchType: "STORE",
    }),
  }),
};

/** The SQL as JSONata: its texts are fixed, and each value goes through $literal. */
const sqlOf = (sql: string, dialect: Dialect): string =>
  SplitSql(sql, dialect)
    .map((part) =>
      typeof part === "string"
        ? text(part)
        : `$literal($lookup($values, ${text(part.value)}), ${text(`:${part.value}`)})`,
    )
    .join(" & ");

const queryTasks = (
  step: PipelineLake,
  id: string,
  from: string,
  lake: Lake,
): Task[] => {
  const sql = step.sql || "";
  const { changes } = ReadSql(sql, lake.dialect);
  const call: Task = {
    id: `${id}_call`,
    ...(lake.query(`{{ outputs.${id}_request.value.sql }}`) as {
      type: string;
    }),
    ...(changes ? lake.noRows : {}),
    timeout: LAKE_TIMEOUT,
    // A change could be made twice.
    ...(changes ? {} : { retry: STORAGE_RETRY }),
  };
  const request = jsonata(
    `${id}_request`,
    from,
    `(${SqlLiteral(lake.dialect)}
  $values := (${step.values || "$"});
  (0).{ "sql": ${sqlOf(sql, lake.dialect)} }
)`,
  );
  if (changes) {
    return [
      request,
      call,
      jsonata(id, `{"input": ${from}, "changed": true}`, asText("$")),
    ];
  }
  // Athena's task gives no file when there are no rows.
  const stored = `{{ outputs.${id}_call.uri ?? outputs.${id}_none.uri }}`;
  const none: Task = {
    id: `${id}_none`,
    type: TYPE.write,
    content: "",
    extension: ".ion",
    runIf: `{{ (outputs.${id}_call.uri ?? '') == '' }}`,
  };
  if (step.result === "csv" || step.result === "json") {
    const isCsv = step.result === "csv";
    return [
      request,
      call,
      none,
      {
        id: `${id}_file`,
        type: isCsv ? TYPE.ionToCsv : TYPE.ionToJson,
        from: stored,
        ...(isCsv ? { header: true } : { newLine: true }),
      },
      jsonata(
        id,
        `{"input": ${from}, "file": {{ {'uri': outputs.${id}_file.uri, 'name': '${isCsv ? "rows.csv" : "rows.jsonl"}', 'type': '${isCsv ? "text/csv" : "application/x-ndjson"}'} | toJson }}}`,
        asText("$"),
      ),
    ];
  }
  return [
    request,
    call,
    {
      ...jsonata(
        `${id}_check`,
        `{{ {'size': outputs.${id}_call.size} | toJson }}`,
        `$error("The query gave " & size & " rows: at most ${MAX_FOUND.toLocaleString("en")} can go to the next step as a list. Use LIMIT, or make a file.")`,
      ),
      runIf: `{{ (outputs.${id}_call.size ?? 0) > ${MAX_FOUND} }}`,
    },
    none,
    { id: `${id}_lines`, type: TYPE.ionToJson, from: stored, newLine: true },
    {
      id: `${id}_text`,
      type: TYPE.readText,
      from: `{{ outputs.${id}_lines.uri }}`,
      as: "JSON_LINES",
    },
    jsonata(
      id,
      `{"input": ${from}, "rows": {{ outputs.${id}_text.text }}}`,
      asText("$"),
    ),
  ];
};

/** `$rows`: a list of objects with something in it. */
const ROWS = (expression: string | null | undefined) =>
  `$given := (${expression || "$"}); $rows := $type($given) = "array" ? $given : $exists($given) ? [$given] : [];
  $count($rows[$type($) != "object"]) > 0 ? $error("Each row must be an object: the names of the columns, with their values.") :`;

const loadTasks = (
  step: PipelineLake,
  id: string,
  from: string,
  lake: Lake,
  credential: CredentialDoc,
  pipelineId: string,
): Task[] => {
  const table = `${step.database}.${step.table}`;
  const request = `outputs.${id}_request.value`;
  const done = jsonata(
    id,
    `{"input": ${from}, "loaded": {{ {'table': '${table}'${step.source === "file" ? "" : `, 'rows': ${request}.count`}} | toJson }}}`,
    asText("$"),
  );
  if (lake.dialect === "bigquery") {
    const load = (uri: string, format: string): Task => ({
      id: `${id}_call`,
      type: TYPE.bigqueryLoad,
      ...googleConnection(credential),
      from: uri,
      destinationTable: `${credential.projectId}.${table}`,
      format,
      createDisposition: "CREATE_NEVER",
      writeDisposition: step.replace ? "WRITE_TRUNCATE" : "WRITE_APPEND",
      ...(format === "CSV" ? { csvOptions: { skipLeadingRows: 1 } } : {}),
      timeout: LAKE_TIMEOUT,
    });
    if (step.source === "file") {
      return [
        jsonata(
          `${id}_request`,
          from,
          `(${OneFile(pipelineId)} $file((${step.file || "file"}), ${text(step.file || "file")}))`,
        ),
        load(
          `{{ ${request}.uri }}`,
          { csv: "CSV", json: "JSON", parquet: "PARQUET" }[
            step.fileFormat || "csv"
          ],
        ),
        done,
      ];
    }
    return [
      jsonata(
        `${id}_request`,
        from,
        `(${ROWS(step.rows)} (0).{ "count": $count($rows), "content": $join([$map($rows, function($r) { $string($r) })], "\\n") })`,
      ),
      {
        id: `${id}_content`,
        type: TYPE.write,
        content: `{{ ${request}.content }}`,
        extension: ".jsonl",
        runIf: `{{ ${request}.count > 0 }}`,
      },
      {
        ...load(`{{ outputs.${id}_content.uri }}`, "JSON"),
        runIf: `{{ ${request}.count > 0 }}`,
      },
      done,
    ];
  }
  const { quote } = lake;
  return [
    jsonata(
      `${id}_request`,
      from,
      `(${SqlLiteral(lake.dialect)} ${ROWS(step.rows)}
  $count($rows) > ${MAX_FOUND} ? $error("Load at most ${MAX_FOUND.toLocaleString("en")} rows at once.") :
  (
    $columns := [$keys($rows)];
    $wrong := $columns[$not($contains($, /^[A-Za-z_][A-Za-z0-9_]{0,127}$/))];
    $count($wrong) > 0 ? $error("Not the name of a column: " & $wrong[0]) :
    (
      $lines := [$map($rows, function($r) { "(" & $join([$map($columns, function($c) { ($v := $lookup($r, $c); $exists($v) ? $one($v, "the column " & $c) : "NULL") })], ", ") & ")" })];
      $sql := ${text(`INSERT INTO ${lake.dialect === "maxcompute" ? "TABLE " : ""}${[...step.database.split("."), step.table].map((name) => `${quote}${name}${quote}`).join(".")} (`)} & $join([$map($columns, function($c) { ${text(quote)} & $c & ${text(quote)} })], ", ") & ") VALUES " & $join($lines, ", ");
      $length($sql) > ${MAX_INSERT} ? $error("These rows are too much for one step: load fewer at once.") :
      (0).{ "count": $count($rows), "sql": $sql }
    )
  )
)`,
    ),
    {
      id: `${id}_call`,
      ...(lake.query(`{{ ${request}.sql }}`) as { type: string }),
      ...lake.noRows,
      timeout: LAKE_TIMEOUT,
      runIf: `{{ ${request}.count > 0 }}`,
    },
    done,
  ];
};

/** A step in a data lake; the next one gets `input` and what is new. */
export const lakeStepTasks = (
  step: PipelineLake,
  id: string,
  from: string,
  credential: CredentialDoc,
  pipelineId: string,
): Task[] => {
  if (!LAKE_TASKS.includes(step.task)) {
    throw new Error("Choose what to do in the data lake.");
  }
  const lake = LAKES[credential.type](credential, step.database);
  return step.task === "query"
    ? queryTasks(step, id, from, lake)
    : loadTasks(step, id, from, lake, credential, pipelineId);
};
