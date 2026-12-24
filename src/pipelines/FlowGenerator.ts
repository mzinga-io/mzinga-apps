import {
  CredentialDoc,
  CredentialMismatch,
  CredentialUses,
  NeedsSasl,
  SecretName,
} from "./CredentialModel";
import {
  FindKestraExpressions,
  Pipeline,
  PipelineHttpRequest,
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
 */
export const FLOW_NAMESPACE = "mzinga.pipelines";
export const SYSTEM_NAMESPACE = "mzinga.system";

/** In the Secret with the pipeline credentials; no credential uses this name. */
export const MZINGA_KEY_SECRET = "MZINGA_API_KEY";
/** The input that has the event, for pipelines that start on Mzinga events. */
export const EVENT_INPUT = "event";
/** ID of the event, on the runs that Mzinga starts. Runs by hand must not have it. */
export const EVENT_LABEL = "event";
/** For a run by hand of a pipeline that listens to a queue or topic. */
const MESSAGE_INPUT = "message";

export type FlowSettings = {
  /** Mzinga as Kestra reaches it; from the configuration, never from a pipeline. */
  mzingaUrl: string;
};

type Task = { id: string; type: string; [property: string]: unknown };
type Input = {
  id: string;
  type: "JSON";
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

const TYPE = {
  jsonata: "io.kestra.plugin.transform.jsonata.TransformValue",
  http: "io.kestra.plugin.core.http.Request",
  exit: "io.kestra.plugin.core.execution.Exit",
  parallel: "io.kestra.plugin.core.flow.Parallel",
  sequential: "io.kestra.plugin.core.flow.Sequential",
  schedule: "io.kestra.plugin.core.trigger.Schedule",
  upsert: "io.mzinga.plugin.kestra.Upsert",
  amqpIn: "io.kestra.plugin.amqp.RealtimeTrigger",
  amqpOut: "io.kestra.plugin.amqp.Publish",
  kafkaIn: "io.kestra.plugin.kafka.RealtimeTrigger",
  kafkaOut: "io.kestra.plugin.kafka.Produce",
  mail: "io.kestra.plugin.email.MailSend",
  fail: "io.kestra.plugin.core.execution.Fail",
};

/** Outlasts a restart of Mzinga or of the target. */
const RETRY = {
  type: "exponential",
  interval: "PT1S",
  maxInterval: "PT30S",
  maxAttempts: 25,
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

const secret = (name: string) => `secret('${name}')`;
const text = (value: unknown) => JSON.stringify(value);
const valueOf = (id: string) => `{{ (outputs.${id}.value ?? null) | toJson }}`;

const jsonata = (id: string, from: string, expression: string): Task => ({
  id,
  type: TYPE.jsonata,
  from,
  expression,
});

/** JSONata; the braces are split so that this text is no Kestra expression. */
const REFUSE_EXPRESSIONS =
  '$refuse := function($what, $s) { ($contains($s, "{" & "{") or $contains($s, "{" & "%") or $contains($s, "{" & "#")) ? $error($what & " contains {" & "{, {" & "% or {" & "#, which is not allowed.") : $s };';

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
      ? `{{ {'code': outputs.${call}.code, 'body': outputs.${call}.body} | toJson }}`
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

const HTTP_OPTIONS = { followRedirects: false };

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

type Context = {
  credentials: Map<string, CredentialDoc>;
  settings: FlowSettings;
  /** Expression, without {{ }}: the same for every attempt of one event. */
  eventKey: string;
  /** Expression for the correlation ID, for events. */
  correlation?: string;
};

/** The request of a step or publication; its result is `outputs.<id>_call`. */
const httpTasks = (
  id: string,
  request: PipelineHttpRequest & { method: string },
  from: string,
  context: Context,
  accepted: number[] = [],
  idempotencyKey?: string,
): Task[] => {
  const credential = request.credential
    ? context.credentials.get(request.credential)
    : undefined;
  const auth = signIn(id, credential);
  const { origin, pathname, search } = new URL(request.url);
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
  const prepare = `(
  $r := ${request.request ? `(${request.request})` : '{"body": $}'};
  ${REFUSE_EXPRESSIONS}
  $path := $exists($r.path) ? $string($r.path) : "";
  $pairs := $r.query ? $each($r.query, function($v, $k) { $encodeUrlComponent($k) & "=" & $encodeUrlComponent($string($v)) }) : [];
  $query := $join($append(${text(search ? [search.slice(1)] : [])}, $pairs), "&");
  $names := $r.headers ? $keys($r.headers) : [];
  $reserved := $names[$lowercase($) in ${text(taken)}];
  $sent := $merge($append([${text(fixed)}], $r.headers ? $each($r.headers, function($v, $k) { { $lowercase($k): $string($v) } }) : []));
  $checked := $each($sent, function($v, $k) { $refuse("Header " & $k, $k & $v) });
  $count($reserved) > 0 ? $error("Header " & $reserved[0] & " is set by Mzinga or by the credential.") :
  ($path != "" and $substring($path, 0, 1) != "/") ? $error("The path must start with /.") :
  $contains($path, "#") ? $error("No # in the path.") :
  $contains($path, ${NOT_IN_A_PATH}) ? $error("The path has characters that a URL can't have: use $encodeUrlComponent.") :
  {
    "uri": $path & ($query != "" ? ($contains($path, "?") ? "&" : "?") & $query : ""),
    "headers": $sent,
    "checked": $count($checked),
    "hasBody": $exists($r.body),
    "body": $r.body
  }
)`;
  const own: Record<string, string> = {
    ...auth.headers,
    ...(context.correlation ? { "x-correlation-id": context.correlation } : {}),
    ...(idempotencyKey ? { "idempotency-key": idempotencyKey } : {}),
  };
  const ownHeaders = Object.entries(own)
    .map(([name, expression]) => `"${name}": ${expression}`)
    .join(", ");
  const query = auth.query
    ? `{{ outputs.${id}_request.value.uri contains "?" ? "&" : "?" }}${auth.query.name}={{ (${auth.query.expression}) | urlencode }}`
    : "";
  return [
    ...auth.tasks,
    jsonata(`${id}_request`, from, prepare),
    {
      id: `${id}_call`,
      type: TYPE.http,
      method: request.method,
      uri: `${base}{{ outputs.${id}_request.value.uri }}${query}`,
      headers: ownHeaders
        ? `{{ outputs.${id}_request.value.headers | merge({${ownHeaders}}) }}`
        : `{{ outputs.${id}_request.value.headers }}`,
      ...(sendsBody
        ? {
            contentType: "application/json",
            body: `{{ outputs.${id}_request.value.hasBody ? (outputs.${id}_request.value.body | toJson) : '' }}`,
          }
        : {}),
      options: {
        ...HTTP_OPTIONS,
        allowedResponseCodes: finalStatuses(accepted),
        ...(auth.auth ? { auth: auth.auth } : {}),
      },
      retry: RETRY,
    },
    refuse(id, `${id}_call`, new URL(request.url).host, accepted),
  ];
};

const stepTasks = (
  step: PipelineStep,
  id: string,
  from: string,
  context: Context,
): Task[] => {
  if (step.blockType === "jsonata") {
    return [jsonata(id, from, step.expression)];
  }
  const call = `outputs.${id}_call`;
  const body =
    step.responseFormat === "json"
      ? `{{ ${call}.body is empty ? 'null' : ${call}.body }}`
      : `{{ (${call}.body ?? '') | toJson }}`;
  return [
    ...httpTasks(id, step, from, context, step.acceptStatuses || []),
    jsonata(
      id,
      `{"input": ${from}, "response": {"status": {{ ${call}.code }}, "headers": {{ ${call}.headers | toJson }}, "body": ${body}}}`,
      `$merge([$, {"response": $merge([response, {"headers": $merge($each(response.headers, function($v, $k) { { $lowercase($k): $string($v[0]) } }))}])}])`,
    ),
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
): Task => {
  const c = credential as any;
  return {
    id,
    type: TYPE.mail,
    from: c.from,
    to: to.join(","),
    subject,
    plainTextContent: content,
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
          apiKey: `{{ ${secret(MZINGA_KEY_SECRET)} }}`,
          records: from,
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
    case "amqp":
      return [
        messageTask(
          id,
          from,
          publication.message,
          `{"routingKey": $exists($r.routingKey) ? $string($r.routingKey) : ${text(publication.routingKey || "")}, "body": $r.body}`,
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
              data: `{{ (outputs.${id}_message.value.body ?? null) | toJson }}`,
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
          `${REFUSE_EXPRESSIONS} {"key": $exists($r.key) ? $refuse("The key", $string($r.key)) : "", "body": $r.body}`,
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
            value: `{{ (outputs.${id}_message.value.body ?? null) | toJson | ${ESCAPE_EXPRESSIONS} }}`,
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
          `{"subject": $replace($exists($r.subject) ? $string($r.subject) : ${text(publication.subject || "")}, /[\\r\\n]+/, " "), "body": $type($r.body) = "string" ? $r.body : $string($r.body, true)}`,
        ),
        mail(
          id,
          credentials.get(publication.credential),
          publication.to,
          `{{ outputs.${id}_message.value.subject }}`,
          `{{ outputs.${id}_message.value.body }}`,
        ),
      ];
  }
};

const messageInput: Input = {
  id: MESSAGE_INPUT,
  type: "JSON",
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
        from: `{{ inputs.${EVENT_INPUT} | toJson }}`,
        triggers: [],
        inputs: [
          {
            id: EVENT_INPUT,
            type: "JSON",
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
        from: `{{ trigger.data ?? (inputs.${MESSAGE_INPUT} | toJson) }}`,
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
        from: `{{ trigger.value ?? (inputs.${MESSAGE_INPUT} | toJson) }}`,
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

/** Letters that a header and an idempotency key may have. */
const EVENT_EXPRESSION = `(
  $clean := function($v) { $substring($replace($string($v), /[^A-Za-z0-9._:-]/, ""), 0, 64) };
  $id := correlationid ? correlationid : id;
  {"correlation": $id ? $clean($id) : null, "hops": $number(hops ? hops : 0)}
)`;

/** Throws an Error with a message for the user when the pipeline can't run. */
export const GenerateFlow = (
  pipeline: Pipeline,
  credentials: Map<string, CredentialDoc>,
  settings: FlowSettings,
): Flow => {
  if (!/^[A-Za-z0-9]{1,64}$/.test(pipeline.id)) {
    throw new Error("Not a pipeline ID");
  }
  // Checked again: restoring a version doesn't validate, and a credential can
  // change after the pipeline was saved.
  const used = CredentialUses(pipeline);
  const problems = [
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
    credentials,
    settings,
    eventKey: `"${pipeline.id}:" ~ ${isEvent ? `(labels.${EVENT_LABEL} ?? execution.id)` : "execution.id"}`,
    ...(isEvent
      ? { correlation: "(outputs.start.value.correlation ?? execution.id)" }
      : {}),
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
  const targets = pipeline.publications.map((publication, index) =>
    publicationTasks(publication, `publish${index + 1}`, from, context),
  );
  if (targets.length === 1) {
    tasks.push(...targets[0]);
  } else {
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
