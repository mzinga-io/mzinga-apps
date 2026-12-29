import type { PayloadRequest } from "mzinga/types";
import { AUDIT_DETAILS_CONTEXT } from "../audit/AuditLog";
import {
  NormalizeRule,
  PreviewAccessRule,
  ValidateAccessRule,
} from "../collections/AccessRules";
import EventSubscriptions from "../collections/Admin/EventSubscriptions";
import { RoleUsages } from "../collections/Roles";
import {
  EVENT_SUBSCRIPTIONS_SLUG,
  FromResource,
  IsValidKey,
  SafeUrl,
  ToResource,
} from "../events/subscriptions/SubscriptionModel";
import type {
  EventSubscriptionDoc,
  EventSubscriptionResource,
} from "../events/subscriptions/SubscriptionModel";
import { IsPlainUrl } from "./HiddenUrls";
import { Refusal } from "./Refusal";
import { ETagOf } from "../management/ManagementApi";
import {
  deleteEntity,
  getEntity,
  LocalWrite,
  putEntity,
} from "../management/entitiesEndpoints";
import {
  deleteEventSubscription,
  putEventSubscriptionByKey,
} from "../management/eventSubscriptionsEndpoints";
import { CAPABILITIES, RoleView } from "../management/rolesEndpoints";
import { ACCESS_RULES_SLUG } from "../utils/AccessRules";
import {
  ROLE_ID_PATTERN,
  ROLES_SLUG,
  RolesRegistry,
} from "../utils/RolesRegistry";

/** A copy without one field. */
export const Without = (value: Record<string, any>, field: string) =>
  Object.fromEntries(Object.entries(value).filter(([key]) => key !== field));

export type Change = {
  action: "save" | "delete";
  /** Only a new pipeline has none yet. */
  id?: string;
  /** Only for the general tools, which know every collection. */
  collection?: string;
  value?: Record<string, any>;
};
export type ApplyOptions = { acceptDataLoss?: boolean; restart?: boolean };

/** A change that was checked, and not made. */
export type Prepared = {
  /** What the caller sees. */
  preview: Record<string, unknown>;
  /** What must still be the same when the change is applied. */
  state: unknown;
  apply: (options: ApplyOptions) => Promise<Record<string, unknown>>;
};

/** Checks a change, as the caller of `req`. */
export type Prepare = (
  req: PayloadRequest,
  change: Change,
) => Promise<Prepared>;

type Call = {
  body?: unknown;
  params?: Record<string, string>;
  query?: Record<string, string>;
  ifMatch?: string;
};

/** On the request: the name of the assistant that a person connected. */
export const ASSISTANT_NAME = Symbol("mzinga.mcp.assistant");

/** The request of a tool: its own body, query and context, the same caller. */
export const ToolRequest = (
  req: PayloadRequest,
  tool: string,
  { body, params = {}, query = {}, ifMatch }: Call = {},
): PayloadRequest =>
  Object.create(req, {
    body: { value: body, writable: true },
    params: { value: params, writable: true },
    query: { value: query, writable: true },
    headers: {
      value: ifMatch ? { "if-match": ifMatch } : {},
      writable: true,
    },
    context: {
      value: {
        [AUDIT_DETAILS_CONTEXT]: {
          via: "mcp",
          tool,
          // Which of the person's assistants it was.
          ...((req as any)[ASSISTANT_NAME]
            ? { assistant: (req as any)[ASSISTANT_NAME] }
            : {}),
        },
      },
      writable: true,
    },
  });

type Handler = (req: PayloadRequest, res: any) => Promise<void>;

/** Calls a handler of the REST API, and gives its answer. */
export const Invoke = async (
  req: PayloadRequest,
  handler: Handler,
  call: Call = {},
): Promise<{ status: number; body: any; etag?: string }> => {
  const answer: { status: number; body: any; etag?: string } = {
    status: 200,
    body: null,
  };
  const res = {
    set: (name: string, value: string) => {
      if (name === "ETag") {
        answer.etag = value;
      }
      return res;
    },
    status: (status: number) => {
      answer.status = status;
      return res;
    },
    json: (body: unknown) => {
      answer.body = body;
      return res;
    },
    type: () => res,
    send: (body: string) => {
      answer.body = JSON.parse(body);
      return res;
    },
    end: () => res,
  };
  const { tool } = (req.context?.[AUDIT_DETAILS_CONTEXT] || {}) as any;
  await handler(ToolRequest(req, tool, call), res);
  return answer;
};

const messagesOf = (body: any): string =>
  (body?.errors || [])
    .map((e: any) => (e.path ? `${e.path}: ${e.message}` : e.message))
    .join(" ") || "Request failed";

/** The answer of a handler, or its refusal. */
export const Ask = async (...args: Parameters<typeof Invoke>) => {
  const answer = await Invoke(...args);
  if (answer.status >= 400) {
    throw new Refusal(messagesOf(answer.body));
  }
  return answer;
};

export const findOne = async (
  req: PayloadRequest,
  collection: string,
  field: string,
  value: string,
): Promise<any> => {
  try {
    const { docs } = await req.payload.find({
      collection,
      where: { [field]: { equals: value } },
      depth: 0,
      limit: 1,
      overrideAccess: false,
      user: req.user,
    } as any);
    return docs[0] || null;
  } catch (error) {
    // An id that can't be one is "not found" for the caller.
    if ((error as Error)?.name === "CastError") return null;
    throw error;
  }
};

const same = (a: unknown, b: unknown) =>
  JSON.stringify(a) === JSON.stringify(b);
const operationOf = (before: unknown, after: unknown) =>
  !before ? "create" : same(before, after) ? "none" : "update";
export const required = (value: Change["value"]): Record<string, any> => {
  if (!value) {
    throw new Refusal("value is required to save.");
  }
  return value;
};
export const found = <T>(doc: T | null): T => {
  if (!doc) {
    throw new Refusal("Not found, or not available to this caller.");
  }
  return doc;
};

export const write = async (
  req: PayloadRequest,
  collection: string,
  id: string | undefined,
  data: Record<string, any>,
) => {
  const options = { collection, data, ...LocalWrite(req) };
  return (await (id
    ? req.payload.update({ ...options, id } as any)
    : req.payload.create(options as any))) as any;
};
export const remove = (req: PayloadRequest, collection: string, id: string) =>
  req.payload.delete({ collection, id, ...LocalWrite(req) } as any);

// ---- Roles

export const PrepareRole: Prepare = async (req, { action, id, value }) => {
  if (RolesRegistry.IsBuiltIn(id)) {
    throw new Refusal("Built-in roles can't be changed or deleted.");
  }
  const doc = await findOne(req, ROLES_SLUG, "id", id);
  const usedBy: Record<string, number> = {};
  if (doc) {
    for (const usage of RoleUsages) {
      const count = await usage.count(req.payload, id);
      if (count) {
        usedBy[usage.label] = count;
      }
    }
  }
  const before = doc && RoleView(doc);
  if (action === "delete") {
    found(doc);
    if (Object.keys(usedBy).length) {
      throw new Refusal(
        `The role is still used by ${Object.entries(usedBy)
          .map(([label, count]) => `${count} ${label}`)
          .join(", ")}. Remove it from them first.`,
      );
    }
    return {
      preview: { operation: "delete", before },
      state: [doc.updatedAt, "delete"],
      apply: async () => {
        await remove(req, ROLES_SLUG, id);
        return { deleted: true };
      },
    };
  }
  const { label, description, capabilities } = required(value);
  if (!ROLE_ID_PATTERN.test(id)) {
    throw new Refusal(
      "id: use 2 to 50 lowercase letters, digits and dashes, starting with a letter.",
    );
  }
  const after = {
    id,
    label: label ?? before?.label ?? id,
    description: description ?? before?.description ?? null,
    builtIn: false,
    capabilities: Object.fromEntries(
      CAPABILITIES.map((c) => [
        c,
        capabilities?.[c] ?? before?.capabilities[c] ?? false,
      ]),
    ),
  };
  const operation = operationOf(before, after);
  return {
    preview: { operation, before, after, ...(doc ? { usedBy } : {}) },
    state: [doc?.updatedAt, operation],
    apply: async () => {
      const saved = await write(req, ROLES_SLUG, doc?.id, {
        ...(doc ? {} : { id }),
        label: after.label,
        description: after.description,
        ...after.capabilities,
      });
      return { role: RoleView(saved) };
    },
  };
};

// ---- Access rules

export const PrepareAccessRule: Prepare = async (
  req,
  { action, id: key, value },
) => {
  const doc = await findOne(req, ACCESS_RULES_SLUG, "key", key);
  const before = doc && NormalizeRule(doc);
  const removing = action === "delete";
  if (removing) {
    found(doc);
  }
  const after = removing
    ? null
    : NormalizeRule({ ...before, ...required(value), key });
  if (after && !after.description) {
    throw new Refusal("description is required.");
  }
  const operation = removing ? "delete" : operationOf(before, after);
  const problems = after ? await ValidateAccessRule(after, req.payload) : [];
  if (problems.length) {
    throw new Refusal(problems.join(" "));
  }
  // A rule that isn't there and one that is off have the same effect.
  const { status, body } = await Invoke(req, PreviewAccessRule, {
    body: { ...(after || { ...before, enabled: false }), id: doc?.id },
  });
  // A rule can outlive its collection, and must still be deletable.
  if (status >= 400 && !removing) {
    throw new Refusal(messagesOf(body));
  }
  const effects = status >= 400 ? null : (body.changes as any[]);
  return {
    preview: {
      operation,
      before,
      after,
      effects: effects ?? "Unknown: the rule doesn't fit its collection now.",
      note: "effects lists who gains or loses what. Rules never apply to admins, and never give more access than the collection.",
    },
    state: [
      doc?.updatedAt,
      operation,
      effects?.map((e) => [
        e.field,
        e.operation,
        e.caller,
        e.before?.result,
        e.after?.result,
      ]),
    ],
    apply: async () => {
      if (removing) {
        await remove(req, ACCESS_RULES_SLUG, doc.id);
        return { deleted: true };
      }
      const saved = await write(req, ACCESS_RULES_SLUG, doc?.id, after);
      return { rule: NormalizeRule(saved) };
    },
  };
};

// ---- Event subscriptions

/**
 * Addresses can hold a key in the user name, the query or the fragment: only
 * the rest is shown (MCP6). Unknown fields, such as a new signing secret, are
 * left out by `ToResource`.
 */
export const SafeSubscription = (resource: EventSubscriptionResource) => {
  const { target } = resource;
  if (target?.type !== "http") {
    return resource;
  }
  const url = SafeUrl(target.url);
  return {
    ...resource,
    target: {
      type: "http",
      url,
      ...(IsPlainUrl(target.url) ? {} : { partOfUrlHidden: true }),
    },
  };
};

const subscriptionProblems = async (
  req: PayloadRequest,
  data: Partial<EventSubscriptionDoc>,
): Promise<string[]> => {
  const problems: string[] = [];
  for (const field of EventSubscriptions.fields as any[]) {
    if (!field.name || !field.validate) {
      continue;
    }
    const result = await field.validate((data as any)[field.name], {
      ...field,
      data,
      siblingData: data,
      operation: "create",
      payload: req.payload,
      t: req.t,
      user: req.user,
    });
    if (result !== true) {
      problems.push(`${field.name}: ${result}`);
    }
  }
  return problems;
};

const SUBSCRIPTION_FIELDS = [
  "description",
  "enabled",
  "collection",
  "field",
  "events",
  "target",
  "envelopeVersion",
  "signing",
];

export const PrepareEventSubscription: Prepare = async (
  req,
  { action, id: key, value },
) => {
  const doc = await findOne(req, EVENT_SUBSCRIPTIONS_SLUG, "key", key);
  const before = doc && ToResource(doc);
  if (before?.managedBy) {
    throw new Refusal(
      `This subscription is managed by ${before.managedBy}: change it there.`,
    );
  }
  const shown = before && SafeSubscription(before);
  if (action === "delete") {
    found(doc);
    return {
      preview: {
        operation: "delete",
        before: shown,
        note: "Deliveries still waiting for this subscription are cancelled.",
      },
      state: [ETagOf(doc), "delete"],
      apply: async () => {
        await Ask(req, deleteEventSubscription, {
          params: { id: before.id },
          ifMatch: ETagOf(doc),
        });
        return { deleted: true };
      },
    };
  }
  const given = required(value);
  if (!IsValidKey(key)) {
    throw new Refusal(
      "id: use 1 to 64 lower-case letters, digits and dashes (no dash at the start or end).",
    );
  }
  let target = given.target ?? before?.target;
  if (given.target?.type === "http") {
    const { url } = given.target;
    if (!IsPlainUrl(url)) {
      throw new Refusal(
        "target.url isn't valid, or has a user name, a query or a fragment. Those can hold a key, so a person must type such an address in the backoffice, in Event subscriptions.",
      );
    }
    // The address as it was shown: what was hidden stays.
    if (
      before?.target.type === "http" &&
      SafeUrl(before.target.url) === SafeUrl(url)
    ) {
      target = before.target;
    }
  }
  const all: Record<string, any> = {
    description: null,
    enabled: true,
    field: null,
    envelopeVersion: 2,
    signing: { enabled: false },
    ...before,
    ...given,
    target,
  };
  const body = Object.fromEntries(SUBSCRIPTION_FIELDS.map((f) => [f, all[f]]));
  body.signing = { enabled: Boolean(body.signing?.enabled) };
  const data = FromResource({ ...body, key });
  const problems = await subscriptionProblems(req, data);
  if (!target) {
    problems.push("target is required.");
  }
  if (problems.length) {
    throw new Refusal(problems.join(" "));
  }
  const current =
    before &&
    Object.fromEntries(
      SUBSCRIPTION_FIELDS.map((f) => [
        f,
        f === "signing"
          ? { enabled: before.signing.enabled }
          : (before as any)[f],
      ]),
    );
  const operation = operationOf(current, body);
  const newSecret = body.signing.enabled && !before?.signing.enabled;
  return {
    preview: {
      operation,
      before: shown,
      after: SafeSubscription({ key, ...body } as any),
      ...(newSecret
        ? {
            note: "Mzinga makes the signing secret. It is never shown here: to get one for the receiver, a person rotates it in the backoffice.",
          }
        : {}),
    },
    state: [doc && ETagOf(doc), operation],
    apply: async () => {
      const { body: saved } = await Ask(req, putEventSubscriptionByKey, {
        params: { key },
        body,
        ifMatch: doc ? ETagOf(doc) : undefined,
      });
      // The answer can have the new signing secret.
      return {
        subscription: SafeSubscription(Without(saved, "secret") as any),
        ...(newSecret
          ? {
              nextStep:
                "A person rotates the signing secret in the backoffice, and gives the new one to the receiver.",
            }
          : {}),
      };
    },
  };
};

// ---- Custom entities

export const PrepareCustomEntity: Prepare = async (
  req,
  { action, id: slug, value },
) => {
  const params = { slug };
  const got = await Invoke(req, getEntity, { params });
  if (got.status >= 400 && got.status !== 404) {
    throw new Refusal(messagesOf(got.body));
  }
  const existing = got.status === 404 ? null : got.body;
  const ifMatch = existing ? got.etag : undefined;
  const removing = action === "delete";
  if (removing) {
    found(existing);
  }
  let body: Record<string, unknown>;
  if (!removing) {
    const { name, definition, status } = required(value);
    if (!existing && status === "published") {
      throw new Refusal(
        "A new custom entity starts as a draft. Save it without status, then publish it as a second change.",
      );
    }
    if (!existing && !definition) {
      throw new Refusal("value.definition is required for a new entity.");
    }
    body = {
      name: name ?? existing?.name ?? slug,
      definition: definition ?? existing.definition,
      status: status ?? existing?.status ?? "draft",
    };
  }
  const handler = removing ? deleteEntity : putEntity;
  const { body: plan } = await Ask(req, handler, {
    params,
    body,
    query: { dryRun: "true" },
  });
  return {
    preview: {
      ...Without(plan, "dryRun"),
      ...(body ? { status: body.status } : {}),
      ...(plan.destructive
        ? {
            warning:
              "This loses stored values or takes documents off the APIs. To apply it, set acceptDataLoss, only when a person agreed to exactly this.",
          }
        : {}),
      ...(plan.restartRequired
        ? {
            note: "Needs a restart of Mzinga to take effect. It isn't started unless restart is set when applying.",
          }
        : {}),
    },
    state: [
      ifMatch,
      plan.operation,
      plan.destructive,
      plan.changes?.map((c: any) => [c.path, c.reason, c.destructive]),
    ],
    apply: async ({ acceptDataLoss, restart }) => {
      if (plan.destructive && !acceptDataLoss) {
        throw new Refusal(
          "This change loses data: acceptDataLoss isn't set. Ask a person first.",
        );
      }
      const { body: saved } = await Ask(req, handler, {
        params,
        body,
        ifMatch,
        query: {
          ...(acceptDataLoss ? { allowDestructive: "true" } : {}),
          ...(restart ? { restart: "true" } : {}),
        },
      });
      return Without(saved, "definition");
    },
  };
};
