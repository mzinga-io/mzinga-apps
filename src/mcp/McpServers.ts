import type { OpenAPIDocument } from "@mzinga/openapi";
import {
  type CallToolResult,
  fromJsonSchema,
  McpServer,
} from "@modelcontextprotocol/server";
import { DescribeEntity, ListEntities } from "./ApiStructure";
import type { McpLevel } from "./McpSettings";

export const readOnly = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};
export const noInput = fromJsonSchema<Record<string, never>>({
  type: "object",
  properties: {},
  additionalProperties: false,
});

export const answer = (value: object): CallToolResult => ({
  content: [{ type: "text", text: JSON.stringify(value) }],
});
export const refusal = (message: string): CallToolResult => ({
  isError: true,
  content: [{ type: "text", text: message }],
});

type Describe = () => Promise<OpenAPIDocument>;

/** The tools of both servers: the structure of the API, never a document. */
const addStructureTools = (
  server: McpServer,
  describe: Describe,
  whose: string,
) => {
  server.registerTool(
    "list_collections",
    {
      title: "List collections",
      description: `Lists the collections and globals of this Mzinga that ${whose} can use, with their REST operations. Structure only, no content.`,
      inputSchema: noInput,
      annotations: readOnly,
    },
    async () => answer({ collections: ListEntities(await describe()) }),
  );
  server.registerTool(
    "describe_collection",
    {
      title: "Describe a collection",
      description: `Describes one collection or global in OpenAPI 3.0: fields, types, allowed values, and the operations that ${whose} can use. Structure only, no content.`,
      inputSchema: fromJsonSchema<{ name: string }>({
        type: "object",
        properties: {
          name: {
            type: "string",
            description: "The name as list_collections gives it",
          },
        },
        required: ["name"],
        additionalProperties: false,
      }),
      annotations: readOnly,
    },
    async ({ name }) => {
      const entity = DescribeEntity(await describe(), name);
      return entity
        ? answer(entity)
        : refusal(
            "Not found, or not available to this caller. Use list_collections for the names.",
          );
    },
  );
  server.registerTool(
    "get_openapi",
    {
      title: "Get the OpenAPI description",
      description: `The whole description of the REST API in OpenAPI 3.0, with what ${whose} can use. It can be long: to look at one collection use describe_collection.`,
      inputSchema: noInput,
      annotations: readOnly,
    },
    async () => answer(await describe()),
  );
};

/** MCP7: the structure of the API that an anonymous caller may use. No data. */
export const CreatePublicServer = (describe: Describe): McpServer => {
  const server = new McpServer(
    { name: "mzinga-public", version: "1" },
    {
      instructions:
        "Describes the public REST API of this Mzinga, to build sites and apps on it. It has no tool that reads content.",
    },
  );
  addStructureTools(server, describe, "an anonymous caller");
  return server;
};

export type BackofficeCaller = {
  id: string;
  name: string;
  roles: string[];
  level: McpLevel;
};

export const CreateBackofficeServer = (
  describe: Describe,
  caller: BackofficeCaller,
  addTools: (server: McpServer) => void = () => undefined,
): McpServer => {
  const server = new McpServer(
    { name: "mzinga-backoffice", version: "1" },
    {
      instructions:
        "Works with this Mzinga as the API client whose key is used: its roles decide what is possible. To change something, call the preview tool, show its result to the person you work for, and call the apply tool only when they agree. Never ask for passwords, keys or other secrets: a person types them in the backoffice.",
    },
  );
  server.registerTool(
    "who_am_i",
    {
      title: "Who am I",
      description:
        "The API client in use, its roles, and what it may do through MCP.",
      inputSchema: noInput,
      annotations: readOnly,
    },
    async () =>
      answer({
        client: caller.name,
        roles: caller.roles,
        mcpAccess: caller.level,
      }),
  );
  addStructureTools(server, describe, "this API client");
  addTools(server);
  return server;
};
