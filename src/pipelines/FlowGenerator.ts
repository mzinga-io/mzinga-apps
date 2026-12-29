import { PipelineOrigin } from "../events/EventContext";
import { ConnectorRequest, FindConnectorProblems } from "./connectors";
import {
  AiProvider,
  AllowedServers,
  CredentialDoc,
  CredentialMismatch,
  CredentialUses,
  WithSystemAddresses,
  NeedsSasl,
  SecretName,
} from "./CredentialModel";
import {
  ATTACHMENTS,
  fileStepTasks,
  finalError,
  FormBody,
  OneFile,
} from "./FileTasks";
import { lakeStepTasks } from "./LakeTasks";
import { translateTasks } from "./TranslateTasks";
import {
  awsConnection,
  googleConnection,
  storageStepTasks,
} from "./StorageTasks";
import {
  asText,
  bare,
  FLOW_NAMESPACE,
  jsonata,
  MZINGA_KEY_SECRET,
  object,
  REFUSE_EXPRESSIONS,
  RETRY,
  secret,
  Task,
  text,
  TYPE,
  valueOf,
} from "./FlowTasks";
import {
  DEFAULT_AI_TOKENS,
  DEFAULT_MAX_PAGES,
  FILE_CONTENT_TYPE,
  FindKestraExpressions,
  FindUnknownBlocks,
  FixedUrlProblem,
  FORM_CONTENT_TYPE,
  HasPageField,
  IsJsonContentType,
  MAX_ITEMS,
  MAX_ITEMS_AT_ONCE,
  MAX_PAUSE_SECONDS,
  MULTIPART_CONTENT_TYPE,
  PageType,
  Pipeline,
  PipelineActionStep,
  PipelineAi,
  PipelineForEachStep,
  PipelineHttpRequest,
  PipelineHttpStep,
  PipelinePages,
  PipelinePublication,
  PipelineStep,
  RESERVED_HEADERS,
} from "./PipelineModel";

/**
 * Turns a pipeline into a Kestra flow (KI2). Pure: no database, no network.
 *
 * Kestra expressions ({{ }}) are written here only. User text goes into the
 * flow as plain values or as JSONata, never into an expression (K17), and data
 * reaches header values only after `REFUSE_EXPRESSIONS`, because Kestra
 * evaluates those twice.
 *
 * Data goes from task to task as JSON text. As an object it would lose every
 * property that is null, and digits of long numbers, when Kestra writes it.
 */
export { FLOW_NAMESPACE, MZINGA_KEY_SECRET };
export const SYSTEM_NAMESPACE = "mzinga.system";

/** The input that has the event, for pipelines that start on Mzinga events. */
export const EVENT_INPUT = "event";
/** ID of the event, on the runs that Mzinga starts. Runs by hand must not have it. */
export const EVENT_LABEL = "event";
/** For a run by hand of a pipeline that listens to a queue or topic. */
export const MESSAGE_INPUT = "message";

/** Kestra keeps a copy of the event with each item: characters for all of them. */
const MAX_COPIED = 100_000_000;

export type FlowSettings = {
  /** Mzinga as Kestra reaches it; from the configuration, never from a pipeline. */
  mzingaUrl: string;
};

type Input = {
  id: string;
  type: "STRING";
  required?: boolean;
  description: string;
};
export type Flow = {
  id: string;
  namespace: string;
  description: string;
  labels: Record<string, string>;
  disabled: boolean;
  concurrency: { limit: number; behavior: "QUEUE" };
  inputs?: Input[];
  tasks: Task[];
  triggers: Task[];
  errors?: Task[];
};

/** 4xx answers that can succeed later: repeated, like 5xx and network errors. */
const TEMPORARY = [408, 409, 425, 429];
const range = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => from + i);
/** Answers that end the attempts; what they mean is decided afterwards. */
const finalStatuses = (accepted: number[] = []) =>
  [...range(200, 208), 226, ...range(300, 308), ...range(400, 499)].filter(
    (s) => !TEMPORARY.includes(s) || accepted.includes(s),
  );

/**
 * For JSON in a property that Kestra evaluates twice: the same JSON, with the
 * second letter of what opens an expression as a JSON escape. JSON itself
 * never has these pairs outside of a text.
 */
const ESCAPE_EXPRESSIONS = String.raw`replace({'{{': '{\u007b', '{%': '{\u0025', '{#': '{\u0023'})`;

/** The message of a run that a server refused. */
const refuse = (
  id: string,
  call: string,
  who: string,
  accepted: number[] = [],
  showAnswer = true,
): Task => ({
  ...jsonata(
    `${id}_check`,
    showAnswer
      ? `{{ {'code': outputs.${call}.code, 'body': outputs.${call}.body ?? ''} | toJson }}`
      : `{{ {'code': outputs.${call}.code} | toJson }}`,
    `$error(${text(`${who} answered HTTP `)} & $string(code)${
      showAnswer
        ? ' & (body ? ": " & $substring($string(body), 0, 500) : "")'
        : ""
    })`,
  ),
  runIf: `{{ outputs.${call}.code >= 300${accepted
    .map((s) => ` and outputs.${call}.code != ${s}`)
    .join("")} }}`,
});

type SignIn = {
  /** Requests that get a token first. */
  tasks: Task[];
  auth?: Record<string, string>;
  /** Header name to Kestra expression, without {{ }}. */
  headers: Record<string, string>;
  query?: { name: string; expression: string };
};

/** Runs the tasks only when the JSONata is true. */
const onlyWhen = (
  id: string,
  from: string,
  condition: string,
  tasks: Task[],
): Task[] => [
  jsonata(`${id}_if`, from, `(${condition}) = true`),
  {
    id: `${id}_when`,
    type: TYPE.sequential,
    runIf: `{{ (outputs.${id}_if.value ?? false) == true }}`,
    tasks,
  },
];

const HTTP_OPTIONS = { followRedirects: false };
/**
 * Kestra logs addresses at DEBUG, and hides a secret only where it is written
 * as it was saved: not where the address has it encoded.
 */
const ADDRESS_WITH_KEY_LOG_LEVEL = "INFO";

const signIn = (id: string, credential?: CredentialDoc): SignIn => {
  if (!credential) {
    return { tasks: [], headers: {} };
  }
  const c = credential as any;
  const own = (field: string, entry?: string) =>
    secret(SecretName(c.name, field, entry));
  /** In a header or a query parameter, after an optional word. */
  const send = (value: string): Omit<SignIn, "tasks"> => {
    const expression = c.sendPrefix ? `"${c.sendPrefix} " ~ ${value}` : value;
    return c.sendIn === "query"
      ? { headers: {}, query: { name: c.sendName, expression } }
      : { headers: { [String(c.sendName).toLowerCase()]: expression } };
  };
  const token = (request: Record<string, unknown>): Task[] => [
    {
      id: `${id}_token`,
      type: TYPE.http,
      method: "POST",
      // Tokens stay out of logs and run data.
      encryptBody: true,
      ...request,
      options: {
        ...HTTP_OPTIONS,
        allowedResponseCodes: finalStatuses(),
        ...((request.options as object) || {}),
      },
      retry: RETRY,
    },
    refuse(`${id}_token`, `${id}_token`, "The sign-in", [], false),
  ];
  const field = (path: string) =>
    `fromJson(outputs.${id}_token.encryptedBody)${path
      .split(".")
      .map((name) => `["${name}"]`)
      .join("")}`;
  switch (credential.type) {
    case "basic":
      return {
        tasks: [],
        headers: {},
        auth: {
          type: "BASIC",
          username: c.username,
          password: `{{ ${own("password")} }}`,
        },
      };
    case "bearer":
      return {
        tasks: [],
        headers: {},
        auth: { type: "BEARER", token: `{{ ${own("token")} }}` },
      };
    case "api-key":
      return { tasks: [], ...send(own("apiKey")) };
    case "deepl":
      return {
        tasks: [],
        headers: { authorization: `"DeepL-Auth-Key " ~ ${own("apiKey")}` },
      };
    case "headers":
      return {
        tasks: [],
        headers: Object.fromEntries(
          (credential.secretHeaders || []).map(({ name }) => [
            String(name).toLowerCase(),
            own("secretHeaders", name),
          ]),
        ),
      };
    case "oauth2": {
      const inBody = c.clientAuthentication === "body";
      return {
        tasks: token({
          uri: c.tokenUrl,
          formData: {
            grant_type: "client_credentials",
            ...(c.scope ? { scope: c.scope } : {}),
            ...(c.audience ? { audience: c.audience } : {}),
            ...(inBody
              ? {
                  client_id: c.clientId,
                  client_secret: `{{ ${own("clientSecret")} }}`,
                }
              : {}),
          },
          ...(inBody
            ? {}
            : {
                options: {
                  auth: {
                    type: "BASIC",
                    username: c.clientId,
                    password: `{{ ${own("clientSecret")} }}`,
                  },
                },
              }),
        }),
        headers: {},
        auth: { type: "BEARER", token: `{{ ${field("access_token")} }}` },
      };
    }
    case "login": {
      const names = (credential.loginFields || []).map((f) => String(f.name));
      const received =
        c.tokenIn === "header"
          ? `outputs.${id}_token.headers["${String(c.tokenPath).toLowerCase()}"][0]`
          : field(c.tokenPath);
      return {
        tasks: token({
          uri: c.loginUrl,
          ...(c.loginFormat === "form"
            ? {
                formData: Object.fromEntries(
                  names.map((n) => [n, `{{ ${own("loginFields", n)} }}`]),
                ),
              }
            : {
                contentType: "application/json",
                body: `{{ {${names
                  .map((n) => `"${n}": ${own("loginFields", n)}`)
                  .join(", ")}} | toJson }}`,
              }),
        }),
        // A header is evaluated twice: a hostile server must not get an
        // expression in there. No real token has a brace.
        ...send(`(${received} | replace({"{": ""}))`),
      };
    }
    default:
      throw new Error(`"${credential.name}" can't be used for HTTP`);
  }
};

export type Context = {
  /** Files are only taken from runs of this pipeline. */
  pipelineId: string;
  credentials: Map<string, CredentialDoc>;
  settings: FlowSettings;
  /** Expression, without {{ }}: the same for every attempt of one event. */
  eventKey: string;
  /** Expression for the correlation ID, for events. */
  correlation?: string;
  /** Expression for the event or message as it came. */
  received?: string;
};

const NEXT_PAGE: Record<PageType, string> = {
  link: "LINK_HEADER",
  address: "ADDRESS",
  cursor: "CURSOR",
  page: "PAGE_NUMBER",
  offset: "OFFSET",
};

/** Properties of the task that reads all pages; settings of another type stay out. */
const pageProperties = (
  pages: PipelinePages & { type: PageType },
  url: URL,
  hosts: string[],
): Record<string, unknown> => {
  const used = <T>(field: keyof PipelinePages, value: T) =>
    HasPageField(pages, field) && value !== ""
      ? (value ?? undefined)
      : undefined;
  const port = url.port || (url.protocol === "https:" ? "443" : "80");
  return Object.fromEntries(
    Object.entries({
      next: NEXT_PAGE[pages.type],
      items: pages.items || undefined,
      nextField: used("next", pages.next),
      nextHeader: used("nextHeader", pages.nextHeader),
      parameter: used("parameter", pages.parameter),
      parameterIn: used("parameterIn", pages.parameterIn)?.toUpperCase(),
      first: used("first", pages.first),
      moreField: used("more", pages.more),
      lastField: used("last", pages.last),
      maxPages: pages.maxPages || DEFAULT_MAX_PAGES,
      servers: [`${url.hostname}:${port}`, ...hosts],
    }).filter(([, value]) => value !== undefined),
  );
};

/** The request of a step or publication; its result is `outputs.<id>_call`. */
const httpTasks = (
  id: string,
  request: PipelineHttpRequest & { method: string },
  from: string,
  context: Context,
  accepted: number[] = [],
  idempotencyKey?: string,
  pages?: PipelinePages | null,
  saveAnswer = false,
): Task[] => {
  const credential = request.credential
    ? context.credentials.get(request.credential)
    : undefined;
  const auth = signIn(id, credential);
  const problem = FixedUrlProblem(request.url);
  if (problem) {
    throw new Error(problem);
  }
  const url = new URL(request.url);
  const { origin, pathname, search } = url;
  const base = origin + (pathname === "/" ? "" : pathname.replace(/\/$/, ""));
  const taken = [
    ...RESERVED_HEADERS,
    ...Object.keys(auth.headers),
    ...(auth.auth ? ["authorization"] : []),
  ];
  const fixed = Object.fromEntries(
    (request.headers || []).map(({ name, value }) => [
      name.toLowerCase(),
      value,
    ]),
  );
  const sendsBody = Boolean(request.request) || request.method !== "GET";
  const contentType = request.contentType || "application/json";
  const isJson = IsJsonContentType(contentType);
  const isForm = contentType === MULTIPART_CONTENT_TYPE;
  const hasFiles = isForm || contentType === FILE_CONTENT_TYPE;
  const body = isJson
    ? asText("$r.body")
    : hasFiles
      ? asText(isForm ? "$form($r.body)" : '$file($r.body, "body")')
      : `($type($r.body) = "string" or $not($exists($r.body)) ? $r.body : ${
          contentType === FORM_CONTENT_TYPE
            ? `$type($r.body) = "object" ? $join($each($r.body, function($v, $k) { $encodeUrlComponent($k) & "=" & $encodeUrlComponent($string($v)) }), "&") : $error("A form needs an object or a text as its body.")`
            : `$error(${text(`With ${contentType}, the body must be a text.`)})`
        })`;
  const prepare = `(
  $r := ${request.request ? `(${request.request})` : isJson ? "{}" : isForm ? '{"body": {"file": file}}' : hasFiles ? '{"body": file}' : '{"body": $}'};
  ${REFUSE_EXPRESSIONS}
  ${hasFiles ? OneFile(context.pipelineId) : ""}
  ${isForm ? FormBody : ""}
  $isFull := $exists($r.url);
  $path := $isFull ? $string($r.url) : $exists($r.path) ? $string($r.path) : "";
  $pairs := $r.query ? $each($r.query, function($v, $k) { $encodeUrlComponent($k) & "=" & $encodeUrlComponent($string($v)) }) : [];
  $query := $join($append($isFull ? [] : ${text(search ? [search.slice(1)] : [])}, $pairs), "&");
  $names := $r.headers ? $keys($r.headers) : [];
  $reserved := $names[$lowercase($) in ${text(taken)}];
  $sent := $merge($append([${text(fixed)}], $r.headers ? $each($r.headers, function($v, $k) { { $lowercase($k): $string($v) } }) : []));
  $checked := $each($sent, function($v, $k) { $refuse("Header " & $k, $k & $v) });
  $count($reserved) > 0 ? $error("Header " & $reserved[0] & " is set by Mzinga or by the credential.") :
  ($isFull and $exists($r.path)) ? $error("Return url or path, not both.") :
  ($isFull and $not($contains($path, ${AllowedServers(request.url, credential?.hosts)}))) ? $error("This step may not call the server of the address: " & $substring($path, 0, 200)) :
  ($not($isFull) and $path != "" and $substring($path, 0, 1) != "/") ? $error("The path must start with /.") :
  $contains($path, "#") ? $error("No # in the path.") :
  $contains($path, ${NOT_IN_A_PATH}) ? $error("The path has characters that a URL can't have: use $encodeUrlComponent.") :
  (0).{
    "uri": ($isFull ? "" : ${text(base)}) & $path & ($query != "" ? ($contains($path, "?") ? "&" : "?") & $query : ""),
    "headers": $sent,
    "checked": $count($checked),
    "hasBody": $exists($r.body),
    "body": ${body}
  }
)`;
  const own: Record<string, string> = {
    ...auth.headers,
    // Mzinga doesn't start a pipeline for its own changes.
    "x-mzinga-origin": text(PipelineOrigin(context.pipelineId)),
    ...(context.correlation
      ? {
          "x-correlation-id": context.correlation,
          // Stops a loop when the request changes something in Mzinga.
          "x-mzinga-hops": "outputs.start.value.nextHops",
        }
      : {}),
    ...(idempotencyKey ? { "idempotency-key": idempotencyKey } : {}),
  };
  const ownHeaders = Object.entries(own)
    .map(([name, expression]) => `"${name}": ${expression}`)
    .join(", ");
  const query = auth.query
    ? `{{ outputs.${id}_request.value.uri contains "?" ? "&" : "?" }}${auth.query.name}={{ (${auth.query.expression}) | urlencode }}`
    : "";
  const sentHeaders = ownHeaders
    ? `outputs.${id}_request.value.headers | merge({${ownHeaders}})`
    : `outputs.${id}_request.value.headers`;
  const sentBody =
    request.request || !isJson
      ? `{{ outputs.${id}_request.value.hasBody ? outputs.${id}_request.value.body : '' }}`
      : from;
  if (pages?.type) {
    return [
      ...auth.tasks,
      jsonata(`${id}_request`, from, prepare),
      {
        id: `${id}_call`,
        type: TYPE.pages,
        method: request.method,
        uri: `{{ outputs.${id}_request.value.uri }}`,
        headers: `{{ ${sentHeaders} | toJson }}`,
        ...(sendsBody ? { contentType, body: sentBody } : {}),
        ...pageProperties(
          { ...pages, type: pages.type },
          url,
          credential?.hosts || [],
        ),
        // On every page; the address of the next one may not have it.
        ...(auth.query
          ? {
              secretQueryName: auth.query.name,
              secretQueryValue: `{{ ${auth.query.expression} }}`,
              logLevel: ADDRESS_WITH_KEY_LOG_LEVEL,
            }
          : {}),
        ...(auth.auth ? { options: { auth: auth.auth } } : {}),
        // No retry: the task repeats a single page by itself.
      },
      refuse(id, `${id}_call`, url.host, accepted),
    ];
  }
  if (hasFiles || saveAnswer) {
    // Kestra's own task sends no file as the body, breaks letters in forms and
    // has no limit for what it downloads.
    return [
      ...auth.tasks,
      jsonata(`${id}_request`, from, prepare),
      {
        id: `${id}_call`,
        type: TYPE.fileRequest,
        method: request.method,
        uri: `{{ outputs.${id}_request.value.uri }}${query}`,
        headers: `{{ ${sentHeaders} | toJson }}`,
        ...(hasFiles
          ? {
              [isForm ? "form" : "file"]:
                `{{ outputs.${id}_request.value.body }}`,
            }
          : sendsBody
            ? { contentType, body: sentBody }
            : {}),
        saveAnswer,
        ...(accepted.length ? { acceptedStatuses: accepted } : {}),
        ...(auth.query ? { logLevel: ADDRESS_WITH_KEY_LOG_LEVEL } : {}),
        ...(auth.auth ? { options: { auth: auth.auth } } : {}),
        failOnRefusal: false,
        retry: RETRY,
      },
      finalError(`${id}_error`, `${id}_call`),
      refuse(id, `${id}_call`, url.host, accepted),
    ];
  }
  return [
    ...auth.tasks,
    jsonata(`${id}_request`, from, prepare),
    {
      id: `${id}_call`,
      type: TYPE.http,
      method: request.method,
      uri: `{{ outputs.${id}_request.value.uri }}${query}`,
      headers: `{{ ${sentHeaders} }}`,
      ...(sendsBody ? { contentType, body: sentBody } : {}),
      ...(auth.query ? { logLevel: ADDRESS_WITH_KEY_LOG_LEVEL } : {}),
      options: {
        ...HTTP_OPTIONS,
        allowedResponseCodes: finalStatuses(accepted),
        ...(auth.auth ? { auth: auth.auth } : {}),
      },
      retry: RETRY,
    },
    refuse(id, `${id}_call`, url.host, accepted),
  ];
};

/** A call can take minutes and costs money: fewer attempts than for a request. */
const AI_TIMEOUT = "PT5M";
const AI_RETRY = {
  type: "exponential",
  interval: "PT5S",
  maxInterval: "PT1M",
  maxAttempts: 5,
};
const MAX_AI_CHARACTERS = 1_000_000;

const AI_PLUGIN: Record<AiProvider, string> = {
  openai: "OpenAI",
  "azure-openai": "AzureOpenAI",
  gemini: "GoogleGemini",
  anthropic: "Anthropic",
  mistral: "MistralAI",
  ollama: "Ollama",
  compatible: "OpenAI",
};

const aiProvider = (credential: CredentialDoc, model?: string | null) => {
  const c = credential as any;
  const provider = c.provider as AiProvider;
  const hasKey = (credential.storedSecrets || []).includes("apiKey");
  const address = c.address && String(c.address).replace(/\/+$/, "");
  if (credential.type === "google") {
    return {
      type: "io.kestra.plugin.ai.provider.GoogleVertexAI",
      modelName: model || c.models?.[0],
      location: c.region,
      ...googleConnection(credential),
    };
  }
  return {
    type: `io.kestra.plugin.ai.provider.${AI_PLUGIN[provider]}`,
    modelName: model || c.models?.[0],
    ...(provider === "ollama"
      ? {}
      : {
          apiKey: hasKey
            ? `{{ ${secret(SecretName(c.name, "apiKey"))} }}`
            : "none",
        }),
    ...(provider === "ollama" || provider === "azure-openai"
      ? { endpoint: address }
      : provider === "compatible"
        ? { baseUrl: address }
        : {}),
  };
};

/**
 * Asks an AI. The instructions are the user's text; the data goes in a message
 * of its own, and is never evaluated. What comes back is checked here, because
 * a model can answer anything.
 */
const aiTasks = (
  step: PipelineAi,
  id: string,
  from: string,
  context: Context,
): Task[] => {
  const call = `outputs.${id}_call`;
  const data = `{{ outputs.${id}_request.value.text }}`;
  const extra = step.instructions ? `\n${step.instructions}` : "";
  const classes = (step.classes || []).map((c) => c.trim());
  const fields = step.fields || [];
  const tasks = {
    ask: {
      messages: [
        ...(step.instructions
          ? [{ type: "SYSTEM", content: step.instructions }]
          : []),
        { type: "USER", content: data },
      ],
    },
    classify: {
      prompt: data,
      classes,
      systemMessage: `Choose the class of the text. Answer with exactly one of these classes and nothing else: ${classes.join(", ")}.${extra}`,
    },
    extract: {
      prompt: data,
      schemaName: "result",
      jsonFields: fields.map((f) => f.name),
      systemMessage: `Read these fields from the text and answer with one JSON object and nothing else. Every value is a text, or empty when the text doesn't say it.\n${fields
        .map((f) => `- ${f.name}${f.description ? `: ${f.description}` : ""}`)
        .join("\n")}${extra}`,
    },
  };
  // Some models write JSON between ``` marks.
  const credential = context.credentials.get(step.credential);
  // Bedrock has a task of its own: with the AI plugin there is no region.
  const isBedrock = credential.type === "aws";
  const out = isBedrock
    ? {
        ask: "content",
        classify: "content",
        extract: "content",
        reason: `(${call}.stopReason ?? '') == 'max_tokens'`,
        model: `${call}.modelId`,
        tokens: `(${call}.inputTokens ?? 0) + (${call}.outputTokens ?? 0)`,
      }
    : {
        ask: "textOutput",
        classify: "classification",
        extract: "extractedJson",
        reason: `(${call}.finishReason ?? '') == 'LENGTH'`,
        model: `${call}.modelName`,
        tokens: `${call}.tokenUsage.totalTokenCount ?? 0`,
      };
  const json = `(${call}.${out.extract} ?? '') | replace({'^\\s*\\x60{3}[a-z]*\\s*': '', '\\s*\\x60{3}\\s*$': ''}, regexp=true)`;
  const answer = {
    ask: `${call}.${out.ask}`,
    classify: `${call}.${out.classify}`,
    extract: `fromJson(${json})`,
  }[step.task];
  const checked = {
    ask: `$type(answer) = "string" and $trim(answer) != "" ? answer : $error("The AI gave no answer.")`,
    classify: `(
    $clean := function($s) { $lowercase($replace($string($s), /^[\\s"'.*]+|[\\s"'.*]+$/, "")) };
    $answer := answer;
    $found := ${text(classes)}[$clean($) = $clean($answer)];
    $count($found) = 1 ? $found[0] : $error("The AI answered with none of the classes: " & $substring($string($answer), 0, 200))
  )`,
    extract: `(
    $answer := answer;
    $names := ${text(fields.map((f) => f.name))};
    $type($answer) != "object" or $count($names[$exists($lookup($answer, $))]) = 0 ? $error("The AI gave none of the fields.") :
    $merge([$map($names, function($n) { ($v := $lookup($answer, $n); { $n: $exists($v) and $v != "" ? $v : null }) })])
  )`,
  }[step.task];
  return [
    jsonata(
      `${id}_request`,
      from,
      `(
  $found := (${step.input || "$"});
  $text := $type($found) = "string" ? $found : $exists($found) and $type($found) != "null" ? $string($found) : "";
  $trim($text) = "" ? $error("There is no text for the AI.") :
  $length($text) > ${MAX_AI_CHARACTERS} ? $error("The text for the AI is too long: at most ${MAX_AI_CHARACTERS} characters.") :
  (0).{ "text": $text }
)`,
    ),
    {
      id: `${id}_call`,
      ...(isBedrock
        ? {
            type: TYPE.bedrock,
            ...awsConnection(credential),
            modelId: step.model || (credential.models as string[])?.[0],
            system:
              step.task === "ask"
                ? step.instructions
                : (tasks[step.task] as any).systemMessage,
            messages: [{ role: "user", content: data }],
            inferenceConfig: { maxTokens: step.maxTokens || DEFAULT_AI_TOKENS },
          }
        : {
            type: TYPE[step.task],
            provider: aiProvider(credential, step.model),
            ...tasks[step.task],
            configuration: { maxToken: step.maxTokens || DEFAULT_AI_TOKENS },
          }),
      timeout: AI_TIMEOUT,
      retry: AI_RETRY,
    },
    jsonata(
      `${id}_check`,
      "{}",
      `$error("The answer of the AI was cut off: allow a longer one.")`,
    ),
    jsonata(
      id,
      `{"input": ${from}, "answer": {{ ${answer} | toJson }}, "model": {{ (${out.model} ?? '') | toJson }}, "tokens": {{ ${out.tokens} }}}`,
      asText(
        `$input := input; $checked := ${checked}; $model := model; $tokens := tokens; ${object('"input": $input, "answer": $checked, "model": $model, "tokens": $tokens')}`,
      ),
    ),
  ].map((task) =>
    task.id === `${id}_check`
      ? { ...task, runIf: `{{ ${out.reason} }}` }
      : task,
  );
};

/** The same for every attempt of one event, and another for each step and item. */
const stepKey = (id: string, { eventKey }: Context, item?: string): string =>
  `(${eventKey}) ~ ":${id}"${item ? ` ~ ":" ~ ${item}` : ""}`;

/** An API call; the next step gets what this one got, and the answer. */
const httpStepTasks = (
  step: PipelineHttpStep,
  id: string,
  from: string,
  context: Context,
  item?: string,
  failure?: { who: string; expression: string },
): Task[] => {
  const call = `outputs.${id}_call`;
  const isFile = step.responseFormat === "file";
  const body =
    step.responseFormat === "json"
      ? // An answer without content, such as 204, has no body at all.
        `{{ (${call}.body ?? '') is empty ? 'null' : ${call}.body }}`
      : `{{ (${call}.body ?? '') | toJson }}`;
  return [
    ...httpTasks(
      id,
      step,
      from,
      context,
      step.acceptStatuses || [],
      // The same key on each page would give the first page again.
      ["GET", "DELETE"].includes(step.method) || step.pages?.type
        ? undefined
        : stepKey(id, context, item),
      step.pages,
      isFile,
    ),
    // Some systems answer 200 to what they refuse.
    ...(failure
      ? [
          jsonata(
            `${id}_answer`,
            `{"body": ${body}}`,
            `($why := (${failure.expression}); $exists($why) ? $error(${text(`${failure.who} refused the request: `)} & $why) : true)`,
          ),
        ]
      : []),
    jsonata(
      id,
      `{"input": ${from}, "response": {"status": {{ ${call}.code }}, "headers": {{ ${call}.headers | toJson }}, ${
        isFile
          ? `"file": {{ (${call}.uri ?? '') is empty ? 'null' : {'uri': ${call}.uri, 'name': ${call}.name, 'type': ${call}.contentType, 'size': ${call}.size} | toJson }}`
          : `"body": ${body}`
      }}}`,
      asText(
        `$merge([$, {"response": $merge([response, {"headers": $merge($each(response.headers, function($v, $k) { { $lowercase($k): $string($v[0]) } }))}])}])`,
      ),
    ),
  ];
};

const actionTasks = (
  action: PipelineActionStep,
  id: string,
  from: string,
  context: Context,
  /** Expression, without {{ }}, that tells apart the items of a list. */
  item?: string,
): Task[] => {
  if (action.blockType === "connector") {
    const { failure, ...request } = ConnectorRequest(action);
    return httpStepTasks(request, id, from, context, item, failure);
  }
  const step = action;
  if (step.blockType === "jsonata") {
    return [jsonata(id, from, asText(step.expression))];
  }
  if (step.blockType === "ai") {
    return aiTasks(step, id, from, context);
  }
  if (step.blockType === "file") {
    return fileStepTasks(step, id, from, {
      pipelineId: context.pipelineId,
      mzingaUrl: context.settings.mzingaUrl,
      key: stepKey(id, context, item),
      correlation: context.correlation,
    });
  }
  if (step.blockType === "lake") {
    return lakeStepTasks(
      step,
      id,
      from,
      context.credentials.get(step.credential),
      context.pipelineId,
    );
  }
  if (step.blockType === "storage") {
    return storageStepTasks(
      step,
      id,
      from,
      context.credentials.get(step.credential),
      context.pipelineId,
    );
  }
  return httpStepTasks(step, id, from, context, item);
};

/**
 * Runs steps for each item of a list. Kestra lists the items in the order they
 * end, the failed ones too, and after a restart an item twice. It runs equal
 * items only once: with its number, each one is different.
 */
const forEachTasks = (
  step: Omit<PipelineForEachStep, "name" | "blockType">,
  id: string,
  from: string,
  context: Context,
): Task[] => {
  const steps: Task[] = [];
  let itemFrom = "{{ fromJson(item.value).v }}";
  step.steps.forEach((action, index) => {
    const own = `${id}_${index + 1}`;
    steps.push(...stepTasks(action, own, itemFrom, context, "item.index"));
    itemFrom = valueOf(own);
  });
  const pause = Math.min(step.pauseSeconds || 0, MAX_PAUSE_SECONDS);
  if (pause > 0) {
    // Holds the item's place, but no worker thread.
    steps.push({
      id: `${id}_pause`,
      type: TYPE.pause,
      pauseDuration: `PT${pause}S`,
    });
  }
  const items = `outputs.${id}_list.value.items`;
  const eventLength = context.received
    ? `{{ (${context.received}) | length }}`
    : "";
  const isTooMuch = eventLength
    ? `$n * ${eventLength} > ${MAX_COPIED} ? $error("The event is too large for a list of " & $n & " items.") :`
    : "";
  return [
    jsonata(
      `${id}_list`,
      from,
      `(
  $found := (${step.items || "$"});
  $list := $type($found) = "array" ? $found : $exists($found) and $type($found) != "null" ? [$found] : [];
  $n := $count($list);
  $n > ${MAX_ITEMS} ? $error("The list has " & $n & " items: at most ${MAX_ITEMS} are possible.") :
  ${isTooMuch}
  (0).{ "items": [$map($list, function($item, $i) { (0).{ "i": $i, "v": ${asText("$item")} } })] }
)`,
      eventLength ? [eventLength] : [],
    ),
    {
      id: `${id}_each`,
      type: TYPE.loop,
      values: `{{ ${items} | toJson }}`,
      concurrencyLimit: Math.min(
        Math.ceil(step.atOnce || MAX_ITEMS_AT_ONCE),
        MAX_ITEMS_AT_ONCE,
      ),
      transmitFailed: step.onItemError !== "continue",
      // Without a text, the item failed.
      outputs: [
        {
          id: "text",
          type: "STRING",
          value: `{{ outputs.${id}_${step.steps.length}.value ?? '' }}`,
        },
      ],
      tasks: steps,
    },
    jsonata(
      id,
      `{"input": ${from}, "items": {{ ${items} | toJson }}, "ended": {{ (outputs.${id}_each.outputs ?? []) | toJson }}}`,
      `(
  $texts := ended[outputs.text != ""]{ $string(item.iteration): outputs.text[0] };
  $input := ${asText("input")};
  $all := [$map(items, function($item, $i) { { "result": $lookup($texts, $string($i)), "failed": "{\\"index\\":" & $i & ",\\"item\\":" & $item.v & "}" } })];
  "{\\"input\\":" & $input & ",\\"results\\":[" & $join($all.result, ",") & "],\\"failed\\":[" & $join($all[$not($exists(result))].failed, ",") & "]}"
)`,
    ),
  ];
};

const stepTasks = (
  step: PipelineStep,
  id: string,
  from: string,
  context: Context,
  item?: string,
): Task[] => {
  const tasks = (own: string) =>
    step.blockType === "forEach"
      ? forEachTasks(step, own, from, context)
      : step.blockType === "translate"
        ? translateTasks(step, own, from, context, (batches, loop, list) =>
            forEachTasks(batches, loop, list, context),
          )
        : actionTasks(step, own, from, context, item);
  if (!step.condition) {
    return tasks(id);
  }
  // A step that doesn't run hands on what it got.
  return [
    ...onlyWhen(id, from, step.condition, tasks(`${id}_run`)),
    {
      id,
      type: TYPE.value,
      format: `{{ outputs.${id}_run.value ?? (${bare(from)}) }}`,
    },
  ];
};

/** The part of a message that JSONata sets, or the result as the body. */
const messageTask = (
  id: string,
  from: string,
  message: string | null | undefined,
  result: string,
): Task =>
  jsonata(
    `${id}_message`,
    from,
    `($r := ${message ? `(${message})` : '{"body": $}'}; ${result})`,
  );

const amqpConnection = (credential: CredentialDoc) => {
  const c = credential as any;
  return {
    host: c.host,
    port: String(c.port),
    username: c.username,
    password: `{{ ${secret(SecretName(c.name, "password"))} }}`,
    virtualHost: c.virtualHost || "/",
    ssl: c.tls !== false,
  };
};

const kafkaProperties = (credential: CredentialDoc) => {
  const c = credential as any;
  const properties: Record<string, string> = {
    "bootstrap.servers": (c.bootstrapServers || []).join(","),
    "security.protocol": c.securityProtocol,
  };
  if (NeedsSasl(c)) {
    const module = String(c.saslMechanism).startsWith("SCRAM")
      ? "org.apache.kafka.common.security.scram.ScramLoginModule"
      : "org.apache.kafka.common.security.plain.PlainLoginModule";
    const quoted = (v: string) => v.replace(/(["\\])/g, "\\$1");
    // Backslash first: the replacements run in one pass.
    const password = `{{ ${secret(SecretName(c.name, "password"))} | replace({"\\\\": "\\\\\\\\", "\\"": "\\\\\\""}) }}`;
    properties["sasl.mechanism"] = c.saslMechanism;
    properties["sasl.jaas.config"] =
      `${module} required username="${quoted(c.username)}" password="${password}";`;
  }
  return properties;
};

const mail = (
  id: string,
  credential: CredentialDoc,
  to: string[],
  subject: string,
  content: string,
  format: "text" | "html" = "text",
  attachments?: string,
): Task => {
  const c = credential as any;
  return {
    id,
    type: TYPE.mail,
    from: c.from,
    to: to.join(","),
    subject,
    [format === "html" ? "htmlTextContent" : "plainTextContent"]: content,
    ...(attachments ? { attachments } : {}),
    host: c.host,
    port: c.port,
    transportStrategy: c.transportStrategy,
    ...(c.username ? { username: c.username } : {}),
    ...((credential.storedSecrets || []).includes("password")
      ? { password: `{{ ${secret(SecretName(c.name, "password"))} }}` }
      : {}),
    retry: { ...RETRY, maxAttempts: 8 },
  };
};

const publicationTasks = (
  publication: PipelinePublication,
  id: string,
  from: string,
  context: Context,
): Task[] => {
  const { credentials, settings, eventKey, correlation } = context;
  const key = `(${eventKey}) ~ ":${id}"`;
  switch (publication.blockType) {
    case "mzinga":
      return [
        {
          id,
          type: TYPE.upsert,
          url: settings.mzingaUrl,
          collection: publication.collectionSlug,
          ...(publication.language ? { locale: publication.language } : {}),
          ...(publication.findBy === "id"
            ? {
                byId: true,
                saveAs: (publication.saveAs || "keep").toUpperCase(),
              }
            : {}),
          apiKey: `{{ ${secret(MZINGA_KEY_SECRET)} }}`,
          records: from,
          origin: PipelineOrigin(context.pipelineId),
          idempotencyKey: `{{ ${key} }}`,
          ...(correlation
            ? {
                correlationId: `{{ ${correlation} }}`,
                hops: "{{ outputs.start.value.hops }}",
              }
            : {}),
          failOnRefusal: false,
          retry: RETRY,
        },
        {
          ...jsonata(
            `${id}_check`,
            `{{ {'error': outputs.${id}.error} | toJson }}`,
            "$error(error)",
          ),
          runIf: `{{ (outputs.${id}.error ?? '') is not empty }}`,
        },
      ];
    case "http":
      return httpTasks(
        id,
        publication,
        from,
        context,
        [],
        publication.method === "DELETE" ? undefined : key,
      );
    case "connector":
      return actionTasks({ ...publication, name: "" }, id, from, context);
    case "amqp":
      return [
        messageTask(
          id,
          from,
          publication.message,
          `(0).{"routingKey": $exists($r.routingKey) ? $string($r.routingKey) : ${text(publication.routingKey || "")}, "body": ${asText("$r.body")}}`,
        ),
        {
          id,
          type: TYPE.amqpOut,
          ...amqpConnection(credentials.get(publication.credential)),
          exchange: publication.exchange || "",
          routingKey: `{{ outputs.${id}_message.value.routingKey }}`,
          serdeType: "STRING",
          from: [
            {
              contentType: "application/json",
              data: publication.message
                ? `{{ outputs.${id}_message.value.body }}`
                : from,
              ...(correlation ? { correlationId: `{{ ${correlation} }}` } : {}),
            },
          ],
          retry: RETRY,
        },
      ];
    case "kafka":
      return [
        messageTask(
          id,
          from,
          publication.message,
          `${REFUSE_EXPRESSIONS} (0).{"key": $exists($r.key) ? $refuse("The key", $string($r.key)) : "", "body": ${asText("$r.body")}}`,
        ),
        {
          id,
          type: TYPE.kafkaOut,
          topic: publication.topic,
          properties: kafkaProperties(credentials.get(publication.credential)),
          keySerializer: "STRING",
          valueSerializer: "STRING",
          from: {
            key: `{{ outputs.${id}_message.value.key }}`,
            value: `{{ ${publication.message ? `outputs.${id}_message.value.body` : `(${bare(from)})`} | ${ESCAPE_EXPRESSIONS} }}`,
          },
          retry: RETRY,
        },
      ];
    case "email":
      return [
        messageTask(
          id,
          from,
          publication.message,
          `${
            publication.attachments
              ? `${OneFile(context.pipelineId)} ${ATTACHMENTS(publication.attachments)}`
              : ""
          } (0).{"subject": $replace($exists($r.subject) ? $string($r.subject) : ${text(publication.subject || "")}, /[\\r\\n]+/, " "), "body": $type($r.body) = "string" ? $r.body : $string($r.body, true)${
            publication.attachments ? ', "attachments": $attachments' : ""
          }}`,
        ),
        mail(
          id,
          credentials.get(publication.credential),
          publication.to,
          `{{ outputs.${id}_message.value.subject }}`,
          `{{ outputs.${id}_message.value.body }}`,
          publication.format || "text",
          publication.attachments
            ? `{{ outputs.${id}_message.value.attachments }}`
            : undefined,
        ),
      ];
  }
};

const messageInput: Input = {
  id: MESSAGE_INPUT,
  type: "STRING",
  required: false,
  description: "To test by hand: a message as JSON.",
};

/**
 * What starts the flow, and what the first step gets. Events have no trigger in
 * Kestra: its realtime triggers hold a worker thread each, so Mzinga's outbox
 * starts the run (PipelineDelivery).
 */
const triggerOf = (
  pipeline: Pipeline,
  credentials: Map<string, CredentialDoc>,
): { triggers: Task[]; from: string; inputs?: Input[] } => {
  const { trigger } = pipeline;
  switch (trigger.type) {
    case "event":
      return {
        from: `{{ inputs.${EVENT_INPUT} }}`,
        triggers: [],
        inputs: [
          {
            id: EVENT_INPUT,
            type: "STRING",
            description: `To test by hand: an event as JSON. Copy one from the inputs of an earlier run, or start from this one: \`${JSON.stringify(
              {
                subject: `${trigger.collectionSlug}/1`,
                data: { operation: trigger.operations?.[0], doc: { id: "1" } },
              },
            )}\``,
          },
        ],
      };
    case "schedule":
      return {
        from: "{{ {'scheduledAt': trigger.date ?? execution.startDate} | toJson }}",
        triggers: [
          {
            id: "schedule",
            type: TYPE.schedule,
            cron: trigger.schedule,
            timezone: trigger.timezone || "UTC",
            // Not again for the times a pipeline was off.
            recoverMissedSchedules: "NONE",
          },
        ],
      };
    case "amqp":
      return {
        from: `{{ trigger.data ?? inputs.${MESSAGE_INPUT} ?? 'null' }}`,
        inputs: [messageInput],
        triggers: [
          {
            id: "amqp",
            type: TYPE.amqpIn,
            ...amqpConnection(credentials.get(trigger.credential)),
            queue: trigger.queue,
            serdeType: "STRING",
          },
        ],
      };
    case "kafka":
      return {
        from: `{{ trigger.value ?? inputs.${MESSAGE_INPUT} ?? 'null' }}`,
        inputs: [messageInput],
        triggers: [
          {
            id: "kafka",
            type: TYPE.kafkaIn,
            topic: trigger.topic,
            groupId: `mzinga-${pipeline.id}`,
            properties: {
              ...kafkaProperties(credentials.get(trigger.credential)),
              "auto.offset.reset": "latest",
            },
            keyDeserializer: "STRING",
            valueDeserializer: "STRING",
          },
        ],
      };
  }
};

/** Not $encodeUrl: in Kestra's JSONata it also encodes the slashes of a path. */
const NOT_IN_A_PATH = String.raw`/[^A-Za-z0-9\-._~%!$&'()*+,;=:@?\/]|%(?![0-9A-Fa-f][0-9A-Fa-f])/`;

/** Headers are evaluated twice, and whoever starts a run can set labels. */
const EVENT_KEY = `((labels.${EVENT_LABEL} ?? execution.id) | replace({"{": ""}))`;

/** Letters that a header and an idempotency key may have. */
const EVENT_EXPRESSION = `(
  $clean := function($v) { $substring($replace($string($v), /[^A-Za-z0-9._:-]/, ""), 0, 64) };
  $id := correlationid ? correlationid : id;
  $hops := $number(hops ? hops : 0);
  {"correlation": $id ? $clean($id) : null, "hops": $hops, "nextHops": $string($hops + 1)}
)`;

/** Throws an Error with a message for the user when the pipeline can't run. */
export const GenerateFlow = (
  saved: Pipeline,
  credentials: Map<string, CredentialDoc>,
  settings: FlowSettings,
): Flow => {
  const pipeline = WithSystemAddresses(saved, credentials);
  if (!/^[A-Za-z0-9]{1,64}$/.test(pipeline.id)) {
    throw new Error("Not a pipeline ID");
  }
  // Checked again: restoring a version doesn't validate, and a credential can
  // change after the pipeline was saved.
  const used = CredentialUses(pipeline);
  const problems = [
    ...FindUnknownBlocks(pipeline),
    ...FindConnectorProblems(pipeline),
    ...FindKestraExpressions(pipeline),
    ...used.flatMap((use) => {
      const credential = credentials.get(use.name);
      return credential
        ? [
            ...FindKestraExpressions(credential),
            ...[CredentialMismatch(use, credential)]
              .filter(Boolean)
              .map((message) => ({ field: use.field, message })),
          ]
        : [
            {
              field: use.field,
              message: `The credential "${use.name}" doesn't exist.`,
            },
          ];
    }),
  ];
  if (problems.length) {
    throw new Error(problems.map((p) => `${p.field}: ${p.message}`).join(" "));
  }
  const { triggers, from: received, inputs } = triggerOf(pipeline, credentials);
  const isEvent = pipeline.trigger.type === "event";
  const context: Context = {
    pipelineId: pipeline.id,
    credentials,
    settings,
    eventKey: `"${pipeline.id}:" ~ ${isEvent ? EVENT_KEY : "execution.id"}`,
    ...(isEvent
      ? { correlation: "(outputs.start.value.correlation ?? execution.id)" }
      : {}),
    ...(pipeline.trigger.type === "schedule"
      ? {}
      : { received: bare(received) }),
  };
  const tasks: Task[] = [];
  if (isEvent) {
    tasks.push(jsonata("start", received, EVENT_EXPRESSION));
  }
  if (pipeline.trigger.condition) {
    tasks.push(
      jsonata("condition", received, `(${pipeline.trigger.condition}) = true`),
      {
        id: "stop",
        type: TYPE.exit,
        state: "SUCCESS",
        runIf: "{{ (outputs.condition.value ?? false) != true }}",
      },
    );
  }
  let from = received;
  (pipeline.steps || []).forEach((step, index) => {
    const id = `step${index + 1}`;
    tasks.push(...stepTasks(step, id, from, context));
    from = valueOf(id);
  });
  const targets = (pipeline.publications || []).map((publication, index) => {
    const id = `publish${index + 1}`;
    const list = publicationTasks(publication, id, from, context);
    return publication.condition
      ? onlyWhen(id, from, publication.condition, list)
      : list;
  });
  if (targets.length === 1) {
    tasks.push(...targets[0]);
  } else if (targets.length) {
    // Without allowFailure, the first target that fails ends the block: the
    // others don't get their next task. The run fails when all have finished.
    tasks.push(
      {
        id: "publications",
        type: TYPE.parallel,
        tasks: targets.map((list, index) => ({
          id: `target${index + 1}`,
          type: TYPE.sequential,
          allowFailure: true,
          tasks: list,
        })),
      },
      {
        id: "result",
        type: TYPE.fail,
        runIf: "{{ tasksWithState('FAILED') | length > 0 }}",
        errorMessage: "Some targets didn't get the data.",
      },
    );
  }
  // Visible in the list of runs: items failed, and the rest went on.
  (pipeline.steps || []).forEach((step, index) => {
    if (step.blockType === "forEach" && step.onItemError === "continue") {
      const loop = `step${index + 1}${step.condition ? "_run" : ""}_each`;
      tasks.push({
        id: `step${index + 1}_warning`,
        type: TYPE.exit,
        state: "WARNING",
        runIf: `{{ (outputs.${loop}.terminatedIterations.FAILED ?? 0) > 0 }}`,
      });
    }
  });
  const { emails, credential } = pipeline.onError || {};
  return {
    id: pipeline.id,
    namespace: FLOW_NAMESPACE,
    description: `${pipeline.name.replace(/\s+/g, " ")}. Made by Mzinga: change it there.`,
    labels: { pipeline: pipeline.id },
    disabled: pipeline.enabled !== true,
    concurrency: { limit: 10, behavior: "QUEUE" },
    tasks,
    triggers,
    ...(inputs ? { inputs } : {}),
    ...(emails?.length
      ? {
          errors: [
            mail(
              "alert",
              credentials.get(credential),
              emails,
              `Pipeline "${pipeline.name.replace(/\s+/g, " ")}" failed`,
              `The pipeline "${pipeline.name}" failed.\n\nRun: {{ execution.id }}\nStarted: {{ execution.startDate }}\n\n{% for error in errorLogs() %}{{ error.message }}\n{% endfor %}`,
            ),
          ],
        }
      : {}),
  };
};

export const PREVIEW_FLOW = "preview";
/** A few at a time: an endless expression holds a worker thread until its time is over. */
const PREVIEWS_AT_ONCE = 4;

/**
 * Evaluates an expression on sample data. Both are inputs, which Kestra puts
 * in as they are: it doesn't look for its own expressions in them.
 */
export const PreviewFlow = (): Flow => ({
  id: PREVIEW_FLOW,
  namespace: SYSTEM_NAMESPACE,
  description: "Made by Mzinga: tries a transformation on sample data.",
  labels: {},
  disabled: false,
  concurrency: { limit: PREVIEWS_AT_ONCE, behavior: "QUEUE" },
  inputs: ["expression", "data"].map((id) => ({
    id,
    type: "STRING",
    description: "",
  })),
  tasks: [
    {
      id: "result",
      type: TYPE.jsonata,
      from: "{{ inputs.data }}",
      expression: "{{ inputs.expression }}",
      timeout: "PT10S",
    },
  ],
  triggers: [],
});

/** Removes old runs every night: Kestra keeps everything otherwise. */
export const CleanupFlow = (days: number): Flow => ({
  id: "cleanup",
  namespace: SYSTEM_NAMESPACE,
  description: "Made by Mzinga: removes old runs.",
  labels: {},
  disabled: false,
  concurrency: { limit: 1, behavior: "QUEUE" },
  tasks: [
    {
      id: "runs",
      type: "io.kestra.plugin.core.execution.PurgeExecutions",
      endDate: `{{ now() | dateAdd(-${days}, 'DAYS') }}`,
      states: ["SUCCESS", "WARNING", "FAILED", "KILLED", "CANCELLED"],
      purgeLog: true,
      purgeMetric: true,
      purgeStorage: true,
    },
    {
      id: "logs",
      type: "io.kestra.plugin.core.log.PurgeLogs",
      endDate: `{{ now() | dateAdd(-${days}, 'DAYS') }}`,
    },
  ],
  triggers: [
    { id: "night", type: TYPE.schedule, cron: "20 3 * * *", timezone: "UTC" },
  ],
});
