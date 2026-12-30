import {
  type CallToolResult,
  fromJsonSchema,
  type McpServer,
} from "@modelcontextprotocol/server";
import type { PayloadRequest } from "mzinga/types";
import { NormalizeRule } from "../collections/AccessRules";
import {
  getEntity,
  getEntityStatus,
  listEntities,
} from "../management/entitiesEndpoints";
import {
  getEventTypes,
  listEventSubscriptions,
} from "../management/eventSubscriptionsEndpoints";
import { CAPABILITIES, listRoles } from "../management/rolesEndpoints";
import { ACCESS_RULES_SLUG, RULE_OPERATIONS } from "../utils/AccessRules";
import { MZingaLogger } from "../utils/MZingaLogger";
import {
  type ApplyOptions,
  Ask,
  type Change,
  type Prepare,
  PrepareAccessRule,
  PrepareCustomEntity,
  PrepareEventSubscription,
  PrepareRole,
  SafeSubscription,
  ToolRequest,
  Without,
} from "./AdministrationChanges";
import { McpSettings } from "./McpSettings";
import { Refusal } from "./Refusal";
import {
  answer,
  type BackofficeCaller,
  noInput,
  readOnly,
  refusal,
} from "./McpServers";
import { IsPreviewCode, MakePreviewCode, PREVIEW_MS } from "./PreviewCode";

export type Schema = Record<string, unknown>;
export const object = (
  properties: Schema,
  required: string[] = [],
): Schema => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});
export const text = (description: string) => ({ type: "string", description });
export const flag = (description: string) => ({ type: "boolean", description });

export type Kind = {
  /** In the names of the tools: `preview_<name>_change`. */
  name: string;
  label: string;
  id: string;
  /** Something new gets its id from Mzinga. */
  idIsMade?: boolean;
  about: string;
  value: Schema;
  /** Needed next to action and id. */
  extra?: Schema;
  options?: Schema;
  prepare: Prepare;
};

const KINDS: Kind[] = [
  {
    name: "role",
    label: "role",
    id: "Name of the role: 2 to 50 lowercase letters, digits and dashes, starting with a letter. Can't be changed later",
    about:
      "What a role can do in content is decided by access rules and by the accessByRoles of custom entities. Built-in roles can't be changed.",
    value: object({
      label: text("Shown in the backoffice"),
      description: text("What the role is for"),
      capabilities: object(
        Object.fromEntries(CAPABILITIES.map((c) => [c, { type: "boolean" }])),
      ),
    }),
    prepare: PrepareRole,
  },
  {
    name: "access_rule",
    label: "access rule",
    id: "Key of the rule: lowercase letters, digits and dashes",
    about:
      "A rule only restricts: it denies an operation or a field, or adds a filter. It never gives access and never applies to admins.",
    value: object({
      description: text("Why the rule exists. Required for a new rule"),
      enabled: flag("Default true"),
      collectionSlug: text("Collection the rule is for"),
      operation: { type: "string", enum: [...RULE_OPERATIONS] },
      field: {
        type: ["string", "null"],
        description: "Path of a field, to restrict only that field",
      },
      roles: {
        type: "array",
        items: { type: "string" },
        description: "Roles it restricts",
      },
      anonymous: flag("Whether it restricts callers who aren't signed in"),
      effect: { type: "string", enum: ["deny", "filter"] },
      where: {
        type: ["object", "null"],
        description:
          'For the effect "filter": only matching documents stay available, for example {"_status":{"equals":"published"}}',
      },
    }),
    prepare: PrepareAccessRule,
  },
  {
    name: "event_subscription",
    label: "event subscription",
    id: "Key of the subscription: lowercase letters, digits and dashes",
    about:
      "Says what Mzinga sends, and where, when documents change. list_event_types has the events and fields.",
    value: object({
      description: { type: ["string", "null"] },
      enabled: flag("Default true"),
      collection: text("Collection whose changes are sent"),
      field: {
        type: ["string", "null"],
        description: "Top-level field, only for field events",
      },
      events: { type: "array", items: { type: "string" }, minItems: 1 },
      target: {
        ...object(
          {
            type: { type: "string", enum: ["http", "rabbitmq"] },
            url: text(
              "For http. Without user name, query or fragment: a person types an address that has them in the backoffice",
            ),
          },
          ["type"],
        ),
      },
      envelopeVersion: { type: "integer", enum: [1, 2] },
      signing: object(
        { enabled: flag("Sign deliveries. http and envelope 2 only") },
        ["enabled"],
      ),
    }),
    prepare: PrepareEventSubscription,
  },
  {
    name: "custom_entity",
    label: "custom entity",
    id: "Slug of the entity: lowercase letters, digits, dashes and underscores",
    about:
      "A custom entity is a collection defined in JSON. A new one is saved as a draft; publish it with a second change. Look at an existing one with get_custom_entity for the syntax.",
    value: object({
      name: text("Shown in the backoffice"),
      definition: {
        type: "object",
        description:
          "The whole definition (fields, accessByRoles, ...): it replaces the one before",
      },
      status: { type: "string", enum: ["draft", "published"] },
    }),
    options: {
      acceptDataLoss: flag(
        "Only when the preview is destructive and a person agreed to it",
      ),
      restart: flag(
        "Start the restart that the change needs. Only when a person asked for it",
      ),
    },
    prepare: PrepareCustomEntity,
  },
];

const changeOf = (input: any): Change => ({
  action: input.action,
  id: input.id,
  ...(input.collection ? { collection: input.collection } : {}),
  ...(input.action === "save" ? { value: input.value } : {}),
});

/** Runs a tool; an error is told without anything internal. */
export const guarded =
  <T>(tool: string, run: (input: T) => Promise<object>) =>
  async (input: T): Promise<CallToolResult> => {
    try {
      return answer(await run(input));
    } catch (error) {
      if (error instanceof Refusal) {
        return refusal(error.message);
      }
      const { status, message, data } = error as any;
      if (status >= 400 && status < 500) {
        const fields = Array.isArray(data)
          ? data.map((d: any) => `${d.field}: ${d.message}`).join(" ")
          : "";
        return refusal(fields || message);
      }
      MZingaLogger.Instance?.error(`[MCP] ${tool}: ${message || error}`);
      return refusal("Unexpected error. The log of Mzinga has the details.");
    }
  };

/** Adds tools that only read. */
export const ReadTools =
  (server: McpServer, req: PayloadRequest) =>
  <T = Record<string, never>>(
    name: string,
    title: string,
    description: string,
    run: (toolReq: PayloadRequest, input: T) => Promise<object>,
    inputSchema: any = noInput,
  ) =>
    server.registerTool(
      name,
      { title, description, inputSchema, annotations: readOnly },
      guarded<T>(name, (input) => run(ToolRequest(req, name), input)) as any,
    );

/**
 * A preview and an apply tool for each kind (MCP5), for API clients with the
 * level "administration".
 */
export const AddChangeTools = (
  server: McpServer,
  req: PayloadRequest,
  caller: BackofficeCaller,
  kinds: Kind[],
) => {
  if (!McpSettings.Allows(caller.level, "administration")) {
    return;
  }

  for (const kind of kinds) {
    const { name, label, prepare } = kind;
    const needed = [
      "action",
      ...(kind.idIsMade ? [] : ["id"]),
      ...Object.keys(kind.extra || {}),
    ];
    const change = {
      action: {
        type: "string",
        enum: ["save", "delete"],
        description:
          "save creates it, or changes the given fields of an existing one",
      },
      id: text(kind.id),
      ...kind.extra,
      value: { ...kind.value, description: "Required to save" },
    };
    /** A preview is worth something only for this client, change and state. */
    const contentOf = (asked: Change, state: unknown) => [
      caller.id,
      name,
      asked,
      state,
    ];
    const previewTool = `preview_${name}_change`;
    const applyTool = `apply_${name}_change`;

    server.registerTool(
      previewTool,
      {
        title: `Preview a change of ${label}`,
        description: `Checks a change of ${label} and says what it would do. Changes nothing. ${kind.about}`,
        inputSchema: fromJsonSchema<any>(object(change, needed) as any),
        annotations: readOnly,
      },
      guarded(previewTool, async (input: any) => {
        const asked = changeOf(input);
        const { preview, state } = await prepare(
          ToolRequest(req, previewTool),
          asked,
        );
        if (preview.operation === "none") {
          return { ...preview, note: "Nothing would change." };
        }
        return {
          ...preview,
          previewCode: MakePreviewCode(
            req.payload.secret,
            contentOf(asked, state),
          ),
          validForMinutes: PREVIEW_MS / 60_000,
        };
      }),
    );
    server.registerTool(
      applyTool,
      {
        title: `Apply a change of ${label}`,
        description: `Makes a change of ${label} that ${previewTool} showed. Send exactly the same action, id and value, with its previewCode, after a person agreed. Refused when something changed since the preview.`,
        inputSchema: fromJsonSchema<any>(
          object(
            {
              ...change,
              previewCode: text(`From ${previewTool}`),
              ...kind.options,
            },
            [...needed, "previewCode"],
          ) as any,
        ),
        annotations: {
          readOnlyHint: false,
          destructiveHint: true,
          idempotentHint: false,
          openWorldHint: false,
        },
      },
      guarded(applyTool, async (input: any) => {
        const asked = changeOf(input);
        const { state, apply } = await prepare(
          ToolRequest(req, applyTool),
          asked,
        );
        if (
          !IsPreviewCode(
            req.payload.secret,
            input.previewCode,
            contentOf(asked, state),
          )
        ) {
          throw new Refusal(
            `Nothing was changed: the preview is too old, is of another change, or something changed since. Call ${previewTool} again.`,
          );
        }
        const { acceptDataLoss, restart } = input as ApplyOptions;
        return { applied: true, ...(await apply({ acceptDataLoss, restart })) };
      }),
    );
  }
};

/**
 * Tools for roles, access rules, event subscriptions and custom entities
 * (MCP5): a change is previewed, then applied with the code of the preview.
 * Only for API clients with the admin role, as in the management API.
 */
export const AddAdministrationTools = (
  server: McpServer,
  req: PayloadRequest,
  caller: BackofficeCaller,
) => {
  if (!caller.roles.includes("admin")) {
    return;
  }
  const addRead = ReadTools(server, req);

  const pageSchema = fromJsonSchema<{ page?: number }>(
    object({ page: { type: "integer", minimum: 1 } }) as any,
  );
  const slugSchema = fromJsonSchema<{ id: string }>(
    object({ id: text("Slug of the entity") }, ["id"]) as any,
  );

  addRead(
    "list_roles",
    "List roles",
    "Every role with what it can do (capabilities).",
    async (r) => (await Ask(r, listRoles)).body,
  );
  addRead(
    "list_access_rules",
    "List access rules",
    "Every access rule: the restrictions added on top of the access of each collection.",
    async (r) => {
      const { docs } = await r.payload.find({
        collection: ACCESS_RULES_SLUG,
        depth: 0,
        overrideAccess: false,
        pagination: false,
        sort: "key",
        user: r.user,
      } as any);
      return { rules: docs.map((doc) => NormalizeRule(doc)) };
    },
  );
  addRead<{ page?: number }>(
    "list_event_subscriptions",
    "List event subscriptions",
    "What Mzinga sends, and where, when documents change. Addresses are shown without user name and query. env lists the ones set in the environment, which can't be changed here.",
    async (r, { page = 1 }) => {
      const { body } = await Ask(r, listEventSubscriptions, {
        query: { source: "all", limit: "200", page: String(page) },
      });
      return { ...body, docs: body.docs.map(SafeSubscription) };
    },
    pageSchema,
  );
  addRead(
    "list_event_types",
    "List event types",
    "The events that can be subscribed to, and the collections and fields that have them.",
    async (r) => {
      const { collections } = (await Ask(r, getEventTypes)).body;
      return {
        collectionEvents: collections[0]?.events ?? [],
        fieldEvents: collections[0]?.fieldEvents ?? [],
        collections: collections.map(({ slug, kind, fields }: any) => ({
          slug,
          kind,
          fields,
        })),
      };
    },
  );
  addRead<{ page?: number }>(
    "list_custom_entities",
    "List custom entities",
    "The collections defined in JSON, with their state. get_custom_entity has the definition.",
    async (r, { page = 1 }) => {
      const { body } = await Ask(r, listEntities, {
        query: { limit: "200", page: String(page) },
      });
      return {
        ...body,
        docs: body.docs.map((doc: any) => Without(doc, "definition")),
      };
    },
    pageSchema,
  );
  addRead<{ id: string }>(
    "get_custom_entity",
    "Get a custom entity",
    "One custom entity with its definition, and whether every instance of Mzinga uses it already.",
    async (r, { id }) => {
      const params = { slug: id };
      const { body } = await Ask(r, getEntity, { params });
      const { converged, restartRequired } = (
        await Ask(r, getEntityStatus, { params })
      ).body;
      return { ...body, converged, restartRequired };
    },
    slugSchema,
  );

  AddChangeTools(server, req, caller, KINDS);
};
