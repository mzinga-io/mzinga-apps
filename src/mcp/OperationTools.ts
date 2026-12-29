import { fromJsonSchema, type McpServer } from "@modelcontextprotocol/server";
import type { PayloadRequest } from "mzinga/types";
import { listAuditLog } from "../management/auditLogEndpoints";
import {
  getDelivery,
  getDeliveryStats,
  listDeliveries,
  replayDelivery,
} from "../management/deliveriesEndpoints";
import {
  listInstances,
  restartInstances,
} from "../management/instancesEndpoints";
import { AccessUtils } from "../utils/AccessUtils";
import { Ask, ToolRequest } from "./AdministrationChanges";
import { flag, guarded, object, ReadTools, text } from "./AdministrationTools";
import { HideUrlsInText } from "./HiddenUrls";
import type { BackofficeCaller } from "./McpServers";
import { McpSettings } from "./McpSettings";
import { IsPreviewCode, MakePreviewCode, PREVIEW_MS } from "./PreviewCode";
import { Refusal } from "./Refusal";

const query = (input: Record<string, unknown>): Record<string, string> =>
  Object.fromEntries(
    Object.entries(input)
      .filter(([, value]) => value !== undefined)
      .map(([key, value]) => [key, String(value)]),
  );
const since = text("Date and time, ISO 8601");
const until = text("Date and time, ISO 8601");
const limit = { type: "integer", minimum: 1, maximum: 100 };
const schemaOf = (properties: Record<string, unknown>, needed: string[] = []) =>
  fromJsonSchema<any>(object(properties, needed) as any);

/** What happened in Mzinga, what it sent, and its running instances. */
export const AddOperationTools = (
  server: McpServer,
  req: PayloadRequest,
  caller: BackofficeCaller,
) => {
  const addRead = ReadTools(server, req);
  const isAdmin = caller.roles.includes("admin");
  if (
    isAdmin ||
    AccessUtils.GetAuditReadRoles().some((role) => caller.roles.includes(role))
  ) {
    addRead<any>(
      "read_audit_log",
      "Read the audit log",
      "Who did what, and when: changes, logins and operations, newest first. Nobody can change it.",
      async (r, input) =>
        (await Ask(r, listAuditLog, { query: query({ limit: 20, ...input }) }))
          .body,
      schemaOf({
        action: text(
          "One or more, with commas: create, update, delete, login, login-failed, ...",
        ),
        collection: text("One or more, with commas"),
        documentId: text("Only this document"),
        actor: text("ID of the person or API client"),
        outcome: { type: "string", enum: ["success", "failure"] },
        administration: flag("Only administration, or only the rest"),
        since,
        until,
        limit,
        page: { type: "integer", minimum: 1 },
      }),
    );
  }
  if (!isAdmin) {
    return;
  }
  addRead<any>(
    "list_deliveries",
    "List deliveries of events",
    "The events that Mzinga sent or tries to send, newest first, with the answer of each receiver. status dead: Mzinga gave up. With eventId: one event. Never the content of an event.",
    async (r, { eventId, ...input }) => {
      const { body } = eventId
        ? await Ask(r, getDelivery, { params: { eventId } })
        : await Ask(r, listDeliveries, {
            query: query({ limit: 20, ...input }),
          });
      return JSON.parse(HideUrlsInText(JSON.stringify(body)));
    },
    schemaOf({
      eventId: text("Only this event"),
      collection: text("Only events of this collection"),
      status: text("For example pending, delivered or dead"),
      since,
      until,
      limit,
      cursor: text("nextCursor of the answer before"),
    }),
  );
  addRead(
    "get_delivery_stats",
    "Get the state of deliveries",
    "How many events wait, were delivered or failed.",
    async (r) => (await Ask(r, getDeliveryStats)).body,
  );
  addRead(
    "list_instances",
    "List running instances",
    "The running instances of Mzinga with their version, and what waits for a restart.",
    async (r) => (await Ask(r, listInstances)).body,
  );
  if (!McpSettings.Allows(caller.level, "administration")) {
    return;
  }

  const annotations = {
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: false,
    openWorldHint: true,
  };
  server.registerTool(
    "replay_delivery",
    {
      title: "Send an event again",
      description:
        "Sends an event again to the receivers that didn't get it. Only when a person asked for it.",
      inputSchema: schemaOf({ eventId: text("From list_deliveries") }, [
        "eventId",
      ]),
      annotations,
    },
    guarded("replay_delivery", async ({ eventId }: any) =>
      Ask(ToolRequest(req, "replay_delivery"), replayDelivery, {
        params: { eventId },
      }).then(({ body }) => body),
    ),
  );
  server.registerTool(
    "restart_mzinga",
    {
      title: "Restart Mzinga",
      description:
        "Replaces the running instances one after the other. The first call changes nothing: it says what would restart, and gives a confirmationCode. Show it to the person, and call again with the code only when they agree.",
      inputSchema: schemaOf({
        confirmationCode: text("From the first call"),
      }),
      annotations: { ...annotations, openWorldHint: false },
    },
    guarded("restart_mzinga", async ({ confirmationCode }: any) => {
      const r = ToolRequest(req, "restart_mzinga");
      const { instances, pendingRestart, restartSupported } = (
        await Ask(r, listInstances)
      ).body;
      if (!restartSupported) {
        throw new Refusal(
          "Mzinga can't restart itself here: that needs Kubernetes and restart.enabled in the chart.",
        );
      }
      // After a restart the instances are others: the code is good once.
      const content = [
        caller.id,
        "restart",
        instances.map((instance: any) => instance.id).sort(),
      ];
      const { secret } = req.payload;
      if (!confirmationCode) {
        return {
          restarted: false,
          instances,
          pendingRestart,
          confirmationCode: MakePreviewCode(secret, content),
          validForMinutes: PREVIEW_MS / 60_000,
        };
      }
      if (!IsPreviewCode(secret, confirmationCode, content)) {
        throw new Refusal(
          "Nothing was restarted: the code is too old, or the instances are others now. Call it again without the code.",
        );
      }
      return {
        restarted: true,
        ...(await Ask(r, restartInstances)).body,
      };
    }),
  );
};
