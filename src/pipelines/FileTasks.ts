import { PipelineOrigin } from "../events/EventContext";
import {
  asText,
  FLOW_NAMESPACE,
  jsonata,
  MZINGA_KEY_SECRET,
  RETRY,
  secret,
  Task,
  text,
  TYPE,
} from "./FlowTasks";
import {
  CREATE_FORMATS,
  CreateFormat,
  PipelineFile,
  READ_FORMATS,
  ReadFormat,
  SEPARATORS,
} from "./PipelineModel";

/**
 * Files in a flow. Between steps, a file is JSON: `{ uri, name, type, size }`.
 * The address can also come from a message or from an answer, and Kestra reads
 * the files of every run: so each one is checked before it is used. A step for
 * each item has a run ID of its own, so the check is per pipeline.
 */
export const OneFile = (pipelineId: string): string => {
  const folder = `kestra:///${FLOW_NAMESPACE.replace(/\./g, "/")}/${pipelineId}/executions/`;
  return `$file := function($f, $what) {
    $type($f) = "object" and $type($f.uri) = "string" and $substring($f.uri, 0, ${folder.length}) = ${text(folder)} and $not($contains($f.uri, /\\.\\.|[%{}\\\\?#\\s]/))
      ? (0).{ "uri": $f.uri, "name": $exists($f.name) ? $string($f.name) : "file", "type": $exists($f.type) ? $string($f.type) : "", "size": $f.size }
      : $error("There is no file of this pipeline in: " & $what) };
  $listed := function($l) { $type($l) = "array" ? $l : $exists($l) and $type($l) != "null" ? [$l] : [] };`;
};

/** The fields of a form: files, texts, and lists of them, which repeat the field. */
export const FormBody = `$value := function($v, $k) { $type($v) = "object" and $exists($v.uri) ? $file($v, $k) : $type($v) in ["object", "array"] ? $string($v) : $v };
  $form := function($b) { $type($b) = "object" ? $merge($each($b, function($v, $k) { { $k: $type($v) = "array" ? [$map($v, function($i) { $value($i, $k) })] : $value($v, $k) } })) : $error("A form with files needs an object as its body.") };`;

/** Kestra evaluates the names again, and refuses two that are the same. */
export const ATTACHMENTS = (expression: string): string =>
  `$found := $map($listed(${expression}), function($f) { $file($f, "the attachments") });
  $attachments := "[" & $join($map($found, function($f, $i, $all) { ($n := $replace($replace($f.name, /[{}\\r\\n]/, "_"), /^\\s*$/, "file"); $same := $count($all[$lowercase(name) = $lowercase($n)]) > 1; $string((0).{ "name": ($same ? $string($i + 1) & "-" : "") & $n, "uri": $f.uri, "contentType": $f.type = "" ? "application/octet-stream" : $f.type })) }), ",") & "]";`;

const TYPES: Record<CreateFormat, string> = {
  csv: "text/csv",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  json: "application/json",
  xml: "application/xml",
  parquet: "application/vnd.apache.parquet",
  txt: "text/plain",
  md: "text/markdown",
  html: "text/html",
};

type FileContext = {
  pipelineId: string;
  mzingaUrl: string;
  /** Expression, without {{ }}: the same for every attempt of this step. */
  key: string;
  correlation?: string;
};

const nameOf = (expression: string | null | undefined, end: string) =>
  `($n := ${expression ? `(${expression})` : '"file"'}; $n := $trim($replace($exists($n) ? $string($n) : "", /[\\/\\\\\\r\\n]+/, "_")); $n := $replace($n, /^[.]+/, ""); $n := $n = "" ? "file" : $n; $lowercase($substring($n, -${end.length + 1})) = ".${end}" ? $n : $n & ".${end}")`;

/** Ends the run with the reason when another attempt can't succeed either. */
export const finalError = (id: string, call: string): Task => ({
  ...jsonata(
    id,
    `{{ {'error': outputs.${call}.error} | toJson }}`,
    "$error(error)",
  ),
  runIf: `{{ (outputs.${call}.error ?? '') is not empty }}`,
});

/** What the step got, and what it adds; `added` is JSON with expressions. */
const result = (id: string, from: string, added: string): Task =>
  jsonata(id, `{"input": ${from}, ${added}}`, asText("$"));

const createTasks = (
  step: PipelineFile,
  id: string,
  from: string,
  format: CreateFormat,
): Task[] => {
  const request = `outputs.${id}_request.value`;
  const isText = ["txt", "md", "html"].includes(format);
  const content = `(${step.content || "$"})`;
  const prepare = jsonata(
    `${id}_request`,
    from,
    `(
  $c := ${content};
  $name := ${nameOf(step.fileName, format)};
  (0).{
    "name": $name,
    "content": ${isText ? '$type($c) = "string" ? $c : $exists($c) and $type($c) != "null" ? $string($c) : $error("There is no text for the file.")' : asText("$c")}
  }
)`,
  );
  const write = (extension: string): Task => ({
    id: `${id}_content`,
    type: TYPE.write,
    content: `{{ ${request}.content }}`,
    extension: `.${extension}`,
  });
  const rows = (rowFormat: string): Task => ({
    id: `${id}_content`,
    type: TYPE.writeRows,
    records: `{{ ${request}.content }}`,
    format: rowFormat,
    ...(rowFormat === "CSV"
      ? { separator: SEPARATORS[step.separator || "comma"] }
      : {}),
  });
  const toIon = (): Task => ({
    id: `${id}_records`,
    type: TYPE.jsonToIon,
    from: `{{ outputs.${id}_content.uri }}`,
    newLine: true,
  });
  const converted = (type: string, more: Record<string, unknown> = {}) => ({
    id: `${id}_file`,
    type,
    from: `{{ outputs.${id}_records.uri }}`,
    ...more,
  });
  const steps: Task[] = {
    csv: () => [rows("CSV")],
    xlsx: () => [rows("EXCEL"), toIon(), converted(TYPE.ionToExcel)],
    parquet: () => [
      rows("PARQUET"),
      toIon(),
      converted(TYPE.ionToParquet, {
        schema: `{{ outputs.${id}_content.schema }}`,
        // Otherwise a text such as "NA" becomes an empty value.
        nullValues: ["\u0001"],
      }),
    ],
    xml: () => [rows("XML"), toIon(), converted(TYPE.ionToXml)],
    json: () => [write("json")],
    txt: () => [write("txt")],
    md: () => [write("md")],
    html: () => [write("html")],
  }[format]();
  return [
    prepare,
    ...steps,
    result(
      id,
      from,
      `"file": {{ {'uri': outputs.${steps[steps.length - 1].id}.uri, 'name': ${request}.name, 'type': '${TYPES[format]}'} | toJson }}`,
    ),
  ];
};

const readTasks = (
  step: PipelineFile,
  id: string,
  from: string,
  format: ReadFormat,
  request: Task,
): Task[] => {
  const uri = `{{ outputs.${id}_request.value.uri }}`;
  const encoding = step.encoding || "utf-8";
  const read = (as: string, source: string): Task => ({
    id: `${id}_text`,
    type: TYPE.readText,
    from: source,
    as,
    ...(source === uri && as !== "BASE64" ? { charset: encoding } : {}),
  });
  const records = (
    type: string,
    more: Record<string, unknown> = {},
    records = `{{ outputs.${id}_records.uri }}`,
  ): Task[] => [
    { id: `${id}_records`, type, from: uri, ...more },
    { id: `${id}_lines`, type: TYPE.ionToJson, from: records, newLine: true },
    read("JSON_LINES", `{{ outputs.${id}_lines.uri }}`),
  ];
  const sheet = step.sheet?.trim();
  const steps: Task[] = {
    csv: () =>
      records(TYPE.csvToIon, {
        fieldSeparator: SEPARATORS[step.separator || "comma"],
        charset: encoding,
        skipEmptyRows: true,
      }),
    xlsx: () =>
      records(
        TYPE.excelToIon,
        { skipEmptyRows: true, ...(sheet ? { sheetsTitle: [sheet] } : {}) },
        `{{ outputs.${id}_records.uris | values | first }}`,
      ),
    parquet: () => records(TYPE.parquetToIon),
    xml: () => records(TYPE.xmlToIon),
    json: () => [read("JSON", uri)],
    text: () => [read("TEXT", uri)],
    base64: () => [read("BASE64", uri)],
  }[format]();
  const isText = format === "text" || format === "base64";
  return [
    request,
    ...steps,
    result(
      id,
      from,
      `"content": {{ outputs.${id}_text.text${isText ? " | toJson" : ""} }}`,
    ),
  ];
};

/** A step that works with files; the next one gets `input` and what is new. */
export const fileStepTasks = (
  step: PipelineFile,
  id: string,
  from: string,
  context: FileContext,
): Task[] => {
  const request = `outputs.${id}_request.value`;
  const call = `outputs.${id}_call`;
  const oneFile = OneFile(context.pipelineId);
  const chosen = `$chosen := $file((${step.file || "file"}), ${text(step.file || "file")});`;
  const mzinga = {
    url: context.mzingaUrl,
    apiKey: `{{ ${secret(MZINGA_KEY_SECRET)} }}`,
    collection: step.collectionSlug,
    failOnRefusal: false,
    retry: RETRY,
  };
  const idOf = `$idOf := function($d) { ($i := $type($d) = "object" ? $d.id : $d; $type($i) in ["string", "number"] ? $string($i) : "") };`;
  switch (step.task) {
    case "load":
      return [
        jsonata(
          `${id}_request`,
          from,
          `(${idOf} $id := $idOf((${step.document || "data.doc.id"})); $id = "" ? $error("There is no ID of a document.") : (0).{"id": $id})`,
        ),
        {
          id: `${id}_call`,
          type: TYPE.readFile,
          ...mzinga,
          documentId: `{{ ${request}.id }}`,
        },
        finalError(`${id}_check`, `${id}_call`),
        result(
          id,
          from,
          `"file": {{ {'uri': ${call}.uri, 'name': ${call}.name, 'type': ${call}.contentType, 'size': ${call}.size} | toJson }}, "document": {{ ${call}.document }}`,
        ),
      ];
    case "create":
      if (!CREATE_FORMATS.includes(step.createFormat)) {
        throw new Error("Choose the format of the file.");
      }
      return createTasks(step, id, from, step.createFormat);
    case "read":
      if (!READ_FORMATS.includes(step.readFormat)) {
        throw new Error("Choose the format of the file.");
      }
      return readTasks(
        step,
        id,
        from,
        step.readFormat,
        jsonata(`${id}_request`, from, `(${oneFile} ${chosen} $chosen)`),
      );
    case "save":
      return [
        jsonata(
          `${id}_request`,
          from,
          `(
  ${oneFile} ${chosen} ${idOf}
  $d := ${step.data ? `(${step.data})` : '{"title": $chosen.name}'};
  $id := ${step.document ? `$idOf((${step.document}))` : '""'};
  $type($d) != "object" ? $error("The fields of the document must be an object.") :
  (0).{ "uri": $chosen.uri, "name": $chosen.name, "type": $chosen.type, "id": $id, "data": ${asText("$d")} }
)`,
        ),
        {
          id: `${id}_call`,
          type: TYPE.saveFile,
          ...mzinga,
          from: `{{ ${request}.uri }}`,
          name: `{{ ${request}.name }}`,
          contentType: `{{ ${request}.type }}`,
          documentId: `{{ ${request}.id }}`,
          data: `{{ ${request}.data }}`,
          origin: PipelineOrigin(context.pipelineId),
          idempotencyKey: `{{ ${context.key} }}`,
          ...(context.correlation
            ? {
                correlationId: `{{ ${context.correlation} }}`,
                hops: "{{ outputs.start.value.hops }}",
              }
            : {}),
        },
        finalError(`${id}_check`, `${id}_call`),
        result(id, from, `"saved": {{ ${call}.document }}`),
      ];
    case "markdown":
      return [
        jsonata(
          `${id}_request`,
          from,
          `($c := (${step.content || "$"}); $type($c) = "string" ? (0).{"text": $c} : $error("The Markdown must be a text."))`,
        ),
        {
          id: `${id}_call`,
          type: TYPE.markdown,
          text: `{{ ${request}.text }}`,
        },
        result(id, from, `"html": {{ ${call}.html | toJson }}`),
      ];
    case "zip":
      return [
        jsonata(
          `${id}_request`,
          from,
          `(
  ${oneFile}
  $list := [$map($listed((${step.files || "files"})), function($f) { $file($f, ${text(step.files || "files")}) })];
  $name := ${nameOf(step.fileName, "zip")};
  $count($list) = 0 ? $error("There are no files for the zip file.") :
  (0).{ "name": $name, "files": ${asText("$list")} }
)`,
        ),
        {
          id: `${id}_call`,
          type: TYPE.zip,
          files: `{{ ${request}.files }}`,
        },
        result(
          id,
          from,
          `"file": {{ {'uri': ${call}.uri, 'name': ${request}.name, 'type': 'application/zip', 'size': ${call}.size} | toJson }}`,
        ),
      ];
    case "unzip":
      return [
        jsonata(`${id}_request`, from, `(${oneFile} ${chosen} $chosen)`),
        {
          id: `${id}_call`,
          type: TYPE.unzip,
          from: `{{ ${request}.uri }}`,
        },
        result(id, from, `"files": {{ ${call}.files }}`),
      ];
    default:
      throw new Error("Choose what to do with the file.");
  }
};
