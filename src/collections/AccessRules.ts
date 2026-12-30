import type { Response } from "express";
import { APIError } from "mzinga/errors";
import type { CollectionConfig, PayloadRequest } from "mzinga/types";
import AccessRulePreviewField from "../components/fields/AccessRulePreviewField";
import {
  FindFilterProblem,
  ACCESS_RULES_SLUG,
  AccessRule,
  AccessRules as Rules,
  PROTECTED_COLLECTIONS,
  RULE_OPERATIONS,
} from "../utils/AccessRules";
import { AccessRulesRegistry } from "../utils/AccessRulesRegistry";
import { AccessUtils, Roles } from "../utils/AccessUtils";
import { MZingaLogger } from "../utils/MZingaLogger";
import { PermissionsMatrix } from "../utils/PermissionsMatrix";
import { SlugUtils } from "../utils/SlugUtils";
import { CollectionSlugField } from "../fields/CollectionSlugField";
import { RefreshWithChange } from "../utils/TransactionUtils";
import { HelpField, HelpInList } from "../components/HelpLink";
import { SendQuestion } from "../privileged/PrivilegedModel";

const access = new AccessUtils();

export const RULE_KEY_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;
const EXPORT_FORMAT = "mzinga-access-rules";
const EXPORT_VERSION = 1;

/** The fields a rule is made of, as exported and imported. */
const RULE_FIELDS = [
  "key",
  "description",
  "enabled",
  "collectionSlug",
  "operation",
  "field",
  "roles",
  "anonymous",
  "effect",
  "where",
] as const;

const isAdmin = (req: PayloadRequest): boolean =>
  Boolean(req.user?.roles?.includes(Roles.Admin));

const fail = (res: Response, status: number, message: string, extra = {}) =>
  res.status(status).json({ errors: [{ message, ...extra }] });

const noStore = (res: Response) => res.set("Cache-Control", "no-store");

const refresh = ({ req }) =>
  RefreshWithChange(AccessRulesRegistry, req, (error) =>
    MZingaLogger.Instance?.error(`[ACCESS-RULES] Refresh failed: ${error}`),
  );

const randomSuffix = () => Math.random().toString(36).slice(2, 6);

/** A key from the description when none is given: `deny-drafts-to-public-x1y2`. */
export const GenerateKey = (description?: string): string => {
  const base = SlugUtils.Slugify(description || "rule")
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 50);
  return `${base || "rule"}-${randomSuffix()}`;
};

/** Only the rule fields, with defaults, always in the same order. */
export const NormalizeRule = (
  input: any,
): Partial<AccessRule> & { [k: string]: unknown } => {
  const effect = input?.effect;
  const rule = {
    key: input?.key || undefined,
    description: input?.description || undefined,
    enabled: input?.enabled !== false,
    collectionSlug: input?.collectionSlug,
    operation: input?.operation,
    field: input?.field || null,
    roles: Rules.RoleIds(input?.roles),
    anonymous: input?.anonymous === true,
    effect,
    where: effect === "filter" ? (input?.where ?? null) : null,
  };
  // Keep RULE_FIELDS and this object in sync.
  return Object.fromEntries(RULE_FIELDS.map((k) => [k, rule[k]])) as any;
};

/**
 * Every check on a rule: the structural ones (AccessRules.Validate), roles
 * that exist, and the filter run once against the database so unknown field
 * paths or operators are refused. Returns error messages.
 */
export const ValidateAccessRule = async (
  rule: Partial<AccessRule>,
  payload: any,
): Promise<string[]> => {
  const collection = payload?.config?.collections?.find(
    (c: any) => c.slug === rule.collectionSlug,
  );
  const errors = Rules.Validate(rule, collection, {
    graphQLEnabled: !payload?.config?.graphQL?.disable,
  });
  if (rule.key !== undefined && !RULE_KEY_PATTERN.test(String(rule.key))) {
    errors.push(
      "The key uses lowercase letters, digits and dashes (up to 64 characters).",
    );
  }
  const roles = Rules.RoleIds(rule.roles);
  if (roles.length && payload?.collections?.roles) {
    const found = await payload.find({
      collection: "roles",
      where: { id: { in: roles } },
      depth: 0,
      overrideAccess: true,
      pagination: false,
    });
    const existing = new Set((found?.docs || []).map((d: any) => String(d.id)));
    const missing = roles.filter((r) => !existing.has(r));
    if (missing.length) {
      errors.push(`Unknown role(s): ${missing.join(", ")}.`);
    }
  }
  const formProblem =
    !errors.length && rule.effect === "filter"
      ? FindFilterProblem(rule.where)
      : null;
  if (formProblem) {
    errors.push(formProblem);
  }
  if (!errors.length && rule.effect === "filter" && rule.where) {
    try {
      if (rule.operation === "readVersions") {
        await payload.findVersions({
          collection: rule.collectionSlug,
          where: rule.where,
          limit: 1,
          depth: 0,
          overrideAccess: true,
        });
      } else {
        await payload.find({
          collection: rule.collectionSlug,
          where: rule.where,
          limit: 1,
          depth: 0,
          overrideAccess: true,
        });
      }
    } catch (error) {
      errors.push(
        `The filter can't be used on "${rule.collectionSlug}": ${
          error instanceof Error ? error.message : error
        }`,
      );
    }
  }
  return errors;
};

/**
 * Filters can hold the time they were made at ("published until now"): a time
 * from this preview is the same in both matrices.
 */
const filterOf = (cell: any, since: number) =>
  JSON.stringify(cell?.where, (_key, value) => {
    const time =
      typeof value === "string" && /^\d{4}-\d{2}-\d{2}T/.test(value)
        ? Date.parse(value)
        : NaN;
    return time >= since && time <= Date.now() ? "now" : value;
  });

const cellsDiffer = (a: any, b: any, since: number) =>
  a?.result !== b?.result || filterOf(a, since) !== filterOf(b, since);

/**
 * POST /api/access-rules/preview { ...rule, id? }
 * The permissions matrix of the rule's collection with the current rules
 * and with the draft (replacing the saved rule with the same id), and the
 * cells that change. Nothing is saved.
 */
export const PreviewAccessRule = async (req: PayloadRequest, res: Response) => {
  noStore(res);
  if (!isAdmin(req)) {
    fail(res, req.user ? 403 : 401, "Forbidden");
    return;
  }
  const draft = NormalizeRule(req.body);
  if (!draft.key) {
    draft.key = "draft";
  }
  const errors = await ValidateAccessRule(draft, req.payload);
  if (errors.length) {
    fail(res, 400, errors.join(" "), { errors });
    return;
  }
  const id = req.body?.id !== undefined ? String(req.body.id) : undefined;
  const current = AccessRulesRegistry.Rules();
  const withDraft = [
    ...current.filter((r) => !id || r.id !== id),
    ...(draft.enabled === false ? [] : [{ ...(draft as AccessRule), id }]),
  ];
  const options = { collection: draft.collectionSlug as string };
  const since = Date.now();
  const before = await PermissionsMatrix.Compute(req, {
    ...options,
    rules: current,
  });
  const after = await PermissionsMatrix.Compute(req, {
    ...options,
    rules: withDraft,
  });
  const changes: any[] = [];
  const [b] = before.collections;
  const [a] = after.collections;
  for (const [operation, row] of Object.entries(a?.operations || {})) {
    for (const [caller, cell] of Object.entries(row)) {
      const old = (b?.operations as any)?.[operation]?.[caller];
      if (cellsDiffer(old, cell, since)) {
        changes.push({ operation, caller, before: old, after: cell });
      }
    }
  }
  for (const field of a?.fields || []) {
    const oldField = b?.fields.find((f) => f.path === field.path);
    for (const [operation, row] of Object.entries(field.operations)) {
      for (const [caller, cell] of Object.entries(row)) {
        const old = (oldField?.operations as any)?.[operation]?.[caller];
        if (cellsDiffer(old, cell, since)) {
          changes.push({
            field: field.path,
            operation,
            caller,
            before: old,
            after: cell,
          });
        }
      }
    }
  }
  res.status(200).json({ changes, before, after });
};

/** GET /api/access-rules/export: every rule as portable JSON (no IDs). */
const exportRules = async (req: PayloadRequest, res: Response) => {
  noStore(res);
  if (!isAdmin(req)) {
    fail(res, req.user ? 403 : 401, "Forbidden");
    return;
  }
  const result = await req.payload.find({
    collection: ACCESS_RULES_SLUG,
    depth: 0,
    overrideAccess: true,
    pagination: false,
    sort: "key",
  });
  res.status(200).json({
    format: EXPORT_FORMAT,
    version: EXPORT_VERSION,
    exportedAt: new Date().toISOString(),
    rules: (result?.docs || []).map((doc: any) => NormalizeRule(doc)),
  });
};

/**
 * POST /api/access-rules/import { rules: [...], mode?: "merge" | "replace", dryRun?: boolean }
 * Rules are matched by `key`: existing ones are updated, new ones created.
 * `replace` also deletes the rules whose key isn't in the import. Every rule
 * is validated before anything is written; one invalid rule stops the import.
 */
const importRules = async (req: PayloadRequest, res: Response) => {
  noStore(res);
  if (!isAdmin(req)) {
    fail(res, req.user ? 403 : 401, "Forbidden");
    return;
  }
  const body = req.body || {};
  const mode = body.mode === "replace" ? "replace" : "merge";
  if (body.mode && body.mode !== "merge" && body.mode !== "replace") {
    fail(res, 400, 'mode must be "merge" or "replace".');
    return;
  }
  if (body.format && body.format !== EXPORT_FORMAT) {
    fail(res, 400, `Unknown format "${body.format}".`);
    return;
  }
  if (!Array.isArray(body.rules)) {
    fail(res, 400, "rules must be an array.");
    return;
  }
  const incoming = body.rules.map((r: any) => NormalizeRule(r));
  const problems: { index: number; key?: string; errors: string[] }[] = [];
  const keys = new Set<string>();
  // An index loop: with the es5 target, for...of over entries() never runs.
  for (let index = 0; index < incoming.length; index++) {
    const rule = incoming[index];
    const errors: string[] = [];
    if (!rule.key) {
      errors.push("Every imported rule needs a key.");
    } else if (keys.has(rule.key)) {
      errors.push(`The key "${rule.key}" appears more than once.`);
    }
    if (!rule.description) {
      errors.push("Every imported rule needs a description.");
    }
    keys.add(rule.key);
    errors.push(...(await ValidateAccessRule(rule, req.payload)));
    if (errors.length) {
      problems.push({ index, key: rule.key, errors });
    }
  }
  if (problems.length) {
    res.status(400).json({
      errors: [{ message: "Nothing was imported: some rules are invalid." }],
      rules: problems,
    });
    return;
  }
  const existing = await req.payload.find({
    collection: ACCESS_RULES_SLUG,
    depth: 0,
    overrideAccess: true,
    pagination: false,
  });
  const byKey = new Map<string, any>(
    (existing?.docs || []).map((doc: any) => [doc.key, doc]),
  );
  const summary = {
    mode,
    dryRun: body.dryRun === true,
    created: [],
    updated: [],
    unchanged: [],
    deleted: [],
  };
  const same = (doc: any, rule: any) =>
    JSON.stringify(NormalizeRule(doc)) === JSON.stringify(NormalizeRule(rule));
  for (const rule of incoming) {
    const doc = byKey.get(rule.key);
    if (!doc) {
      summary.created.push(rule.key);
    } else if (same(doc, rule)) {
      summary.unchanged.push(rule.key);
    } else {
      summary.updated.push(rule.key);
    }
  }
  if (mode === "replace") {
    for (const key of Array.from(byKey.keys())) {
      if (!keys.has(key)) {
        summary.deleted.push(key);
      }
    }
  }
  if (summary.dryRun) {
    res.status(200).json(summary);
    return;
  }
  const options = { depth: 0, overrideAccess: true, user: req.user };
  for (const rule of incoming) {
    const doc = byKey.get(rule.key);
    if (!doc) {
      await req.payload.create({
        collection: ACCESS_RULES_SLUG,
        data: rule,
        ...options,
      });
    } else if (summary.updated.includes(rule.key)) {
      await req.payload.update({
        collection: ACCESS_RULES_SLUG,
        id: doc.id,
        data: rule,
        ...options,
      });
    }
  }
  for (const key of summary.deleted) {
    await req.payload.delete({
      collection: ACCESS_RULES_SLUG,
      id: byKey.get(key).id,
      ...options,
    });
  }
  await AccessRulesRegistry.Refresh(req.payload);
  res.status(200).json(summary);
};

const withErrors =
  (handler: (req: PayloadRequest, res: Response) => Promise<void>) =>
  async (req: PayloadRequest, res: Response) => {
    try {
      await handler(req, res);
    } catch (error) {
      if (SendQuestion(res, error)) {
        return;
      }
      MZingaLogger.Instance?.error(
        `[ACCESS-RULES] ${req.method} ${req.path}: ${error}`,
      );
      fail(res, 500, error instanceof Error ? error.message : String(error));
    }
  };

/**
 * Restrictions admins add without a release (decision AC12). A rule can only
 * narrow access: deny an operation (or a field), or add a filter that is
 * AND-ed with the collection's own rule. It never grants anything, never
 * applies to admins, and can't target users, roles, API clients or the rules
 * themselves.
 */
const AccessRules: CollectionConfig = {
  slug: ACCESS_RULES_SLUG,
  labels: { singular: "Access rule", plural: "Access rules" },
  admin: {
    components: { BeforeListTable: [HelpInList("access-rules")] },
    useAsTitle: "description",
    defaultColumns: [
      "description",
      "collectionSlug",
      "operation",
      "field",
      "effect",
      "enabled",
    ],
    group: "Admin",
    description:
      "Rules only restrict: they deny an operation or a field, or add a filter on top of the collection's own access. They never apply to admins. See Access control > Permissions for the result.",
  },
  access: {
    ...access.GetIsAdminOnly(),
    readVersions: access.GetIsAdmin,
  },
  versions: {
    maxPerDoc: 50,
  },
  endpoints: [
    { path: "/export", method: "get", handler: withErrors(exportRules) as any },
    {
      path: "/import",
      method: "post",
      handler: withErrors(importRules) as any,
    },
    {
      path: "/preview",
      method: "post",
      handler: withErrors(PreviewAccessRule) as any,
    },
  ],
  hooks: {
    beforeValidate: [
      ({ data, originalDoc }) => {
        if (data && !data.key && !originalDoc?.key) {
          data.key = GenerateKey(data.description);
        }
        return data;
      },
    ],
    beforeChange: [
      async ({ data, originalDoc, req }) => {
        const rule = NormalizeRule({ ...originalDoc, ...data });
        const errors = await ValidateAccessRule(rule, req.payload);
        if (errors.length) {
          throw new APIError(errors.join(" "), 400);
        }
        return {
          ...data,
          field: rule.field,
          where: rule.where,
          roles: rule.roles,
        };
      },
    ],
    afterChange: [refresh],
    afterDelete: [refresh],
  },
  fields: [
    HelpField("access-rules"),
    {
      name: "description",
      type: "text",
      required: true,
      admin: {
        description: "What the rule is for. Shown in the permissions matrix.",
      },
    },
    {
      name: "key",
      type: "text",
      unique: true,
      index: true,
      admin: {
        position: "sidebar",
        description:
          "Stable name used by export and import. Generated from the description when empty.",
      },
      validate: (value: unknown) =>
        value === undefined ||
        value === null ||
        value === "" ||
        RULE_KEY_PATTERN.test(String(value))
          ? true
          : "Use lowercase letters, digits and dashes (up to 64 characters).",
    },
    {
      name: "enabled",
      type: "checkbox",
      defaultValue: true,
      admin: { position: "sidebar" },
    },
    // Any collection except the protected ones, custom entities created
    // while the instance runs included.
    CollectionSlugField({ exclude: PROTECTED_COLLECTIONS }),
    {
      name: "operation",
      type: "select",
      required: true,
      options: RULE_OPERATIONS.map((op) => ({
        label: op === "readVersions" ? "read versions" : op,
        value: op,
      })),
    },
    {
      name: "field",
      type: "text",
      admin: {
        description:
          "Optional. A field path such as `price` or `meta.note`: the rule then denies that field only (create, read or update).",
      },
    },
    {
      name: "roles",
      type: "relationship",
      relationTo: "roles",
      hasMany: true,
      maxDepth: 0,
      filterOptions: { id: { not_equals: "admin" } },
      admin: {
        description:
          "Empty: everyone except admins, anonymous requests included. Otherwise only callers (users or API clients) with one of these roles.",
      },
    },
    {
      name: "anonymous",
      label: "Also applies to anonymous requests",
      type: "checkbox",
      defaultValue: false,
      admin: {
        condition: (data) =>
          Array.isArray(data?.roles) && data.roles.length > 0,
      },
    },
    {
      name: "effect",
      type: "select",
      required: true,
      defaultValue: "deny",
      options: [
        { label: "Deny", value: "deny" },
        { label: "Filter (only matching records)", value: "filter" },
      ],
    },
    {
      name: "where",
      label: "Filter",
      type: "json",
      admin: {
        condition: (data) => data?.effect === "filter",
        description:
          'A query on the collection, AND-ed with its own access, for example {"isPrivate": {"equals": false}}. For read versions, use version paths such as {"version.isPrivate": {"equals": false}}. Fixed values only.',
      },
    },
    {
      name: "preview",
      type: "ui",
      admin: {
        components: { Field: AccessRulePreviewField },
      },
    },
  ],
};

export default AccessRules;
