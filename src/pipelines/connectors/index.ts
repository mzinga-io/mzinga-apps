import type {
  PipelineConnectorCall,
  PipelineHttpStep,
  Problem,
} from "../PipelineModel";
import { ValidateJsonata } from "../PipelineModel";
import { AzureDevOps } from "./AzureDevOps";
import type {
  Connector,
  ConnectorField,
  ConnectorOperation,
} from "./Connector";
import { Dynamics } from "./Dynamics";
import { GitHub } from "./GitHub";
import { GitLab } from "./GitLab";
import { HubSpot } from "./HubSpot";
import { Jira } from "./Jira";
import { JiraService } from "./JiraService";
import { Salesforce } from "./Salesforce";
import { ServiceNow } from "./ServiceNow";
import { Slack } from "./Slack";
import { Teams, TeamsWorkflow } from "./Teams";

/** Work tools and business systems (K34, K51). New ones are a description, not code. */
export const CONNECTORS: Record<string, Connector> = {
  jira: Jira,
  jiraService: JiraService,
  azureDevOps: AzureDevOps,
  gitlab: GitLab,
  github: GitHub,
  slack: Slack,
  teamsRead: Teams,
  teamsSend: TeamsWorkflow,
  salesforce: Salesforce,
  hubspot: HubSpot,
  dynamics: Dynamics,
  serviceNow: ServiceNow,
};

const own = <T>(record: Record<string, T>, key: unknown): T | undefined =>
  typeof key === "string" && Object.prototype.hasOwnProperty.call(record, key)
    ? record[key]
    : undefined;

export const ConnectorOf = (step: any): Connector | undefined =>
  own(CONNECTORS, step?.system);

export const OperationOf = (step: any): ConnectorOperation | undefined =>
  own(ConnectorOf(step)?.operations || {}, step?.operation);

export const ConnectorUrl = (step: any): string =>
  String(step?.url || ConnectorOf(step)?.defaultUrl || "");

/** A value is a fixed text, or `{ "jsonata": "…" }`. */
export type ConnectorValue = string | { jsonata: string };

export const JsonataOf = (value: unknown): string | undefined =>
  value && typeof value === "object" && "jsonata" in value
    ? String((value as { jsonata: unknown }).jsonata ?? "")
    : undefined;

const isEmpty = (value: unknown): boolean =>
  value === undefined ||
  value === null ||
  (JsonataOf(value) ?? String(value)).trim() === "";

const valueProblem = (field: ConnectorField, value: unknown): string | null => {
  if (isEmpty(value)) {
    return field.required ? `${field.label} is required.` : null;
  }
  const jsonata = JsonataOf(value);
  if (jsonata !== undefined) {
    const valid = ValidateJsonata(jsonata);
    return valid === true ? null : `${field.label}: ${valid}`;
  }
  if (typeof value !== "string") {
    return `${field.label}: use a text, or { "jsonata": "…" }.`;
  }
  if (field.kind === "object") {
    return `${field.label}: only JSONata is possible here.`;
  }
  return field.kind === "choice" && !field.options?.includes(value)
    ? `${field.label}: use one of ${field.options?.join(", ")}.`
    : null;
};

/** What is wrong with the values of one step or target. */
export const FindValueProblems = (step: any): string[] => {
  const operation = OperationOf(step);
  if (!operation) {
    return [];
  }
  const values = step.values ?? {};
  if (typeof values !== "object" || Array.isArray(values)) {
    return ["Use an object with a value for each field."];
  }
  const names = operation.fields.map(({ name }) => name);
  return [
    ...Object.keys(values)
      .filter((name) => !names.includes(name) && !isEmpty(values[name]))
      .map((name) => `"${name}" isn't a field of this operation.`),
    ...operation.fields.flatMap(
      (field) => valueProblem(field, values[field.name]) ?? [],
    ),
  ];
};

const problemsOf = (path: string, step: any): Problem[] => {
  if (!ConnectorOf(step)) {
    return [
      {
        field: `${path}.system`,
        message: `Use one of: ${Object.keys(CONNECTORS).join(", ")}.`,
      },
    ];
  }
  if (!OperationOf(step)) {
    return [
      {
        field: `${path}.operation`,
        message: `Use one of: ${Object.keys(ConnectorOf(step)!.operations).join(", ")}.`,
      },
    ];
  }
  const url = ConnectorUrl(step);
  return [
    // Without one, the address of the credential is used.
    ...(url || step.credential
      ? []
      : [{ field: `${path}.url`, message: "This field is required." }]),
    ...(step.system === "teamsSend" && /[?&]sig=/i.test(url)
      ? [
          {
            field: `${path}.url`,
            message:
              "The part after sig= is a secret: move it to a credential of type api-key, sent as the query parameter sig.",
          },
        ]
      : []),
    ...FindValueProblems(step).map((message) => ({
      field: `${path}.values`,
      message,
    })),
  ];
};

/** Of every connector of a pipeline, the ones in a "for each" included. */
export const FindConnectorProblems = (pipeline: any): Problem[] => {
  const find = (path: string, blocks: any): Problem[] =>
    (Array.isArray(blocks) ? blocks : []).flatMap((block, index) => [
      ...(block?.blockType === "connector"
        ? problemsOf(`${path}.${index}`, block)
        : []),
      ...find(`${path}.${index}.steps`, block?.steps),
    ]);
  return [
    ...find("steps", pipeline?.steps),
    ...find("publications", pipeline?.publications),
  ];
};

const text = (value: unknown) => JSON.stringify(value);

const definitionOf = (field: ConnectorField, value: unknown): string => {
  const name = `$f_${field.name}`;
  const jsonata = JsonataOf(value);
  const found =
    jsonata !== undefined
      ? `(${jsonata})`
      : field.kind === "list"
        ? text(
            String(value)
              .split(",")
              .map((v) => v.trim())
              .filter(Boolean),
          )
        : text(value);
  return [
    // One item, too, is a list.
    field.kind === "list" && jsonata !== undefined
      ? `${name}_v := ${found}; ${name} := $exists(${name}_v) ? [${name}_v];`
      : `${name} := ${found};`,
    ...(field.required
      ? [
          `$not($exists(${name})) or ${name} = null or ${name} = "" ? $error(${text(`${field.label} is empty.`)});`,
        ]
      : []),
  ].join(" ");
};

type ConnectorFailure = { who: string; expression: string };

/**
 * The connector as a step "API call": it gets the same protection, repeats and
 * paging. Values with a wrong form are refused before.
 */
export const ConnectorRequest = (
  step: PipelineConnectorCall,
): PipelineHttpStep & { failure?: ConnectorFailure } => {
  const connector = ConnectorOf(step);
  const operation = OperationOf(step);
  if (!connector || !operation) {
    throw new Error("Not a known work tool or operation.");
  }
  const values = (step.values || {}) as Record<string, unknown>;
  const { body, path, query } = operation;
  const parts = [
    ...(path ? [`"path": ${path}`] : []),
    ...(query ? [`"query": ${query}`] : []),
    ...(body ? [`"body": ${body}`] : []),
  ];
  // Every value is read from what the step gets, before the object is made.
  const request = [
    "(",
    ...operation.fields
      .filter(({ name }) => !isEmpty(values[name]))
      .map((field) => `  ${definitionOf(field, values[field.name])}`),
    '  $part := function($v) { ($s := $string($v); $s in [".", ".."] ? $error("Not possible in an address: " & $s) : $encodeUrlComponent($s)) };',
    `  (0).{ ${parts.join(", ")} }`,
    ")",
  ].join("\n");
  return {
    blockType: "http",
    name: step.name || operation.label,
    url: ConnectorUrl(step),
    method: operation.method,
    headers: Object.entries({
      ...connector.headers,
      ...operation.headers,
    }).map(([name, value]) => ({
      name,
      value,
    })),
    credential: step.credential,
    contentType: operation.contentType,
    request,
    responseFormat: operation.answer || "json",
    acceptStatuses: step.acceptStatuses,
    pages: operation.pages,
    failure: connector.failure
      ? { who: connector.label, expression: connector.failure }
      : undefined,
  };
};
