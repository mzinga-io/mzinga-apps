import { EXPRESSION_REFUSED, FindKestraExpressions } from "./PipelineModel";

/** What every task of a generated flow is made with (see FlowGenerator). */
export const FLOW_NAMESPACE = "mzinga.pipelines";

/** In the Secret with the pipeline credentials; no credential uses this name. */
export const MZINGA_KEY_SECRET = "MZINGA_API_KEY";

export type Task = { id: string; type: string; [property: string]: unknown };

export const TYPE = {
  jsonata: "io.kestra.plugin.transform.jsonata.TransformValue",
  http: "io.kestra.plugin.core.http.Request",
  exit: "io.kestra.plugin.core.execution.Exit",
  loop: "io.kestra.plugin.core.flow.Loop",
  parallel: "io.kestra.plugin.core.flow.Parallel",
  sequential: "io.kestra.plugin.core.flow.Sequential",
  schedule: "io.kestra.plugin.core.trigger.Schedule",
  upsert: "io.mzinga.plugin.kestra.Upsert",
  translation: "io.mzinga.plugin.kestra.Translation",
  pages: "io.mzinga.plugin.kestra.RequestPages",
  amqpIn: "io.kestra.plugin.amqp.RealtimeTrigger",
  amqpOut: "io.kestra.plugin.amqp.Publish",
  kafkaIn: "io.kestra.plugin.kafka.RealtimeTrigger",
  kafkaOut: "io.kestra.plugin.kafka.Produce",
  mail: "io.kestra.plugin.email.MailSend",
  fail: "io.kestra.plugin.core.execution.Fail",
  pause: "io.kestra.plugin.core.flow.Pause",
  value: "io.kestra.plugin.core.debug.Return",
  ask: "io.kestra.plugin.ai.completion.ChatCompletion",
  classify: "io.kestra.plugin.ai.completion.Classification",
  extract: "io.kestra.plugin.ai.completion.JSONStructuredExtraction",
  readFile: "io.mzinga.plugin.kestra.ReadFile",
  saveFile: "io.mzinga.plugin.kestra.SaveFile",
  writeRows: "io.mzinga.plugin.kestra.WriteRows",
  readText: "io.mzinga.plugin.kestra.ReadText",
  zip: "io.mzinga.plugin.kestra.Zip",
  unzip: "io.mzinga.plugin.kestra.Unzip",
  markdown: "io.mzinga.plugin.kestra.MarkdownToHtml",
  fileRequest: "io.mzinga.plugin.kestra.FileRequest",
  write: "io.kestra.plugin.core.storage.Write",
  s3: "io.kestra.plugin.aws.s3",
  gcs: "io.kestra.plugin.gcp.gcs",
  azureBlob: "io.kestra.plugin.azure.storage.blob",
  oss: "io.kestra.plugin.alibaba.oss",
  bigquery: "io.kestra.plugin.gcp.bigquery.Query",
  bigqueryLoad: "io.kestra.plugin.gcp.bigquery.Load",
  athena: "io.kestra.plugin.aws.athena.Query",
  maxcompute: "io.kestra.plugin.alibaba.maxcompute.Query",
  databricks: "io.kestra.plugin.databricks.sql.Query",
  fabric: "io.kestra.plugin.microsoft.fabric.warehouse.Query",
  trino: "io.kestra.plugin.jdbc.trino.Query",
  bedrock: "io.kestra.plugin.aws.bedrock.Converse",
  jsonToIon: "io.kestra.plugin.serdes.json.JsonToIon",
  ionToJson: "io.kestra.plugin.serdes.json.IonToJson",
  ionToExcel: "io.kestra.plugin.serdes.excel.IonToExcel",
  excelToIon: "io.kestra.plugin.serdes.excel.ExcelToIon",
  ionToParquet: "io.kestra.plugin.serdes.parquet.IonToParquet",
  parquetToIon: "io.kestra.plugin.serdes.parquet.ParquetToIon",
  ionToXml: "io.kestra.plugin.serdes.xml.IonToXml",
  xmlToIon: "io.kestra.plugin.serdes.xml.XmlToIon",
  ionToCsv: "io.kestra.plugin.serdes.csv.IonToCsv",
  csvToIon: "io.kestra.plugin.serdes.csv.CsvToIon",
};

/** Outlasts a restart of Mzinga or of the target. */
export const RETRY = {
  type: "exponential",
  interval: "PT1S",
  maxInterval: "PT30S",
  maxAttempts: 25,
};

export const secret = (name: string) => `secret('${name}')`;
export const text = (value: unknown) => JSON.stringify(value);
/** The JSON text that a task returned with `asText`. */
export const valueOf = (id: string) => `{{ outputs.${id}.value }}`;
/** JSONata: the result of an expression as JSON text; "null" when there is none. */
export const asText = (expression: string) =>
  `($v := (${expression}); $s := $string(${object('"v": $v')}); $length($s) > 2 ? $substring($s, 5, $length($s) - 6) : "null")`;

/** Without a limit, one endless transformation holds a worker thread for good. */
const JSONATA_TIMEOUT = "PT1M";

/**
 * Kestra evaluates its own expressions in the JSONata too, so user text must
 * not have any here. It was checked before, but as it was written: this is
 * what Kestra gets. `own` are the expressions that the generator adds itself.
 */
export const jsonata = (
  id: string,
  from: string,
  expression: string,
  own: string[] = [],
): Task => {
  const rest = own.reduce((left, part) => left.replace(part, " "), expression);
  if (FindKestraExpressions(rest).length) {
    throw new Error(EXPRESSION_REFUSED);
  }
  return {
    id,
    type: TYPE.jsonata,
    from,
    expression,
    timeout: JSONATA_TIMEOUT,
  };
};

/**
 * JSONata: an object made next to an empty list would change that list to
 * `[null]` in Kestra, and one made next to a list evaluates its expressions
 * once for each item. So it is made next to a 0.
 */
export const object = (properties: string) => `(0).{ ${properties} }`;
/** A Kestra expression without its {{ }}, to use it in another one. */
export const bare = (expression: string) =>
  expression.replace(/^\{\{|\}\}$/g, "").trim();

/** JSONata; the braces are split so that this text is no Kestra expression. */
export const REFUSE_EXPRESSIONS =
  '$refuse := function($what, $s) { ($contains($s, "{" & "{") or $contains($s, "{" & "%") or $contains($s, "{" & "#")) ? $error($what & " contains {" & "{, {" & "% or {" & "#, which is not allowed.") : $s };';
