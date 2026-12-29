import { validOperators } from "mzinga/dist/types/constants";
import type { Where } from "mzinga/types";
import { FieldPaths } from "./FieldPaths";

export const ACCESS_RULES_SLUG = "access-rules";

/**
 * What is wrong with the form of a filter. The database ignores a condition
 * whose form it doesn't know, and the rule would then limit nothing.
 */
export const FindFilterProblem = (where: unknown): string | null => {
  if (!where || typeof where !== "object" || Array.isArray(where)) {
    return 'A filter is an object, such as { "status": { "equals": "open" } }.';
  }
  const conditions = Object.entries(where);
  if (!conditions.length) {
    return "A filter needs at least one condition.";
  }
  for (const [name, value] of conditions) {
    if (["and", "or"].includes(name.toLowerCase())) {
      if (!Array.isArray(value) || !value.length) {
        return `"${name}" needs a list of filters.`;
      }
      const problem = value.map(FindFilterProblem).find(Boolean);
      if (problem) {
        return problem;
      }
      continue;
    }
    const operators =
      value && typeof value === "object" && !Array.isArray(value)
        ? Object.keys(value)
        : [];
    if (!operators.length) {
      return `"${name}" needs an operator, such as { "${name}": { "equals": … } }.`;
    }
    const unknown = operators.find(
      (operator) => !(validOperators as readonly string[]).includes(operator),
    );
    if (unknown) {
      return `"${unknown}" (in "${name}") isn't an operator. Use one of: ${validOperators.join(", ")}. A field in a group is written with a dot, such as "address.city".`;
    }
  }
  return null;
};

/**
 * Collections rules can never target, so admins can't lock themselves (or
 * the rules) out. Rules never apply to callers with the `admin` role either.
 */
export const PROTECTED_COLLECTIONS = [
  "users",
  "roles",
  "api-clients",
  ACCESS_RULES_SLUG,
];

export const RULE_OPERATIONS = [
  "create",
  "read",
  "update",
  "delete",
  "readVersions",
  "unlock",
] as const;
export const RULE_FIELD_OPERATIONS = ["create", "read", "update"];
/** Operations where a rule can add a filter; the others accept `deny` only. */
export const RULE_FILTER_OPERATIONS = [
  "read",
  "update",
  "delete",
  "readVersions",
];

export type RuleOperation = (typeof RULE_OPERATIONS)[number];
export type RuleEffect = "deny" | "filter";

export type AccessRule = {
  id?: string;
  key: string;
  description?: string;
  enabled?: boolean;
  /** Target collection slug (`collection` is reserved by Mongoose). */
  collectionSlug: string;
  operation: RuleOperation;
  /** Dotted field path (see FieldPaths). Empty: the whole collection. */
  field?: string | null;
  /** Empty: every caller except admins, anonymous requests included. */
  roles?: string[];
  /** With roles listed: also requests without a user. */
  anonymous?: boolean;
  effect: RuleEffect;
  where?: Where | null;
};

/** What the matrix shows about a rule that changed a cell. */
export type RuleReference = {
  id?: string;
  key: string;
  description?: string;
  effect: RuleEffect;
};

const ORIGINAL = Symbol.for("mzinga.accessRules.original");

type Wrapped = ((args: any) => unknown) & {
  [ORIGINAL]?: { fn: ((args: any) => unknown) | undefined };
};

const isPromise = (value: unknown): value is Promise<unknown> =>
  Boolean(value) && typeof (value as any).then === "function";

const roleIdsOf = (roles: unknown): string[] =>
  Array.isArray(roles)
    ? roles
        .map((r) => (r && typeof r === "object" ? (r as any).id : r))
        .filter((r): r is string => typeof r === "string" && Boolean(r))
    : [];

export const AccessRules = {
  /**
   * True when the rule restricts this caller. Admins are never restricted. A
   * rule without roles applies to everyone else, anonymous requests
   * included; with roles, to callers that hold one of them, and to anonymous
   * requests only when `anonymous` is set.
   */
  AppliesTo(rule: AccessRule, user: any): boolean {
    const userRoles = roleIdsOf(user?.roles);
    if (userRoles.includes("admin")) {
      return false;
    }
    const roles = roleIdsOf(rule.roles);
    if (!user) {
      return roles.length === 0 || rule.anonymous === true;
    }
    return roles.length === 0 || roles.some((r) => userRoles.includes(r));
  },

  /** Rules for a collection operation (field empty) or a field operation. */
  Targets(
    rule: AccessRule,
    collection: string,
    operation: string,
    field?: string,
  ): boolean {
    return (
      rule.collectionSlug === collection &&
      rule.operation === operation &&
      (rule.field || undefined) === (field || undefined)
    );
  },

  /**
   * Combines an access result with the rules that apply: any `deny` gives
   * false; each `filter` is AND-ed with the result. A false result stays
   * false. Keeps synchronous results synchronous.
   */
  Restrict<T>(result: T | Promise<T>, rules: AccessRule[]): unknown {
    if (rules.some((r) => r.effect === "deny")) {
      return false;
    }
    const filters = rules
      .filter((r) => r.effect === "filter" && r.where)
      .map((r) => r.where as Where);
    const combine = (value: unknown) => {
      if (!value || !filters.length) {
        return value;
      }
      const parts =
        value === true || typeof value !== "object"
          ? filters
          : [value as Where, ...filters];
      return parts.length === 1 ? parts[0] : { and: parts };
    };
    return isPromise(result) ? result.then(combine) : combine(result);
  },

  Reference(rule: AccessRule): RuleReference {
    return {
      ...(rule.id ? { id: rule.id } : {}),
      key: rule.key,
      ...(rule.description ? { description: rule.description } : {}),
      effect: rule.effect,
    };
  },

  /**
   * Wraps an access function so the current rules restrict it. `rulesFor`
   * returns the rules that apply to the call. Without rules the original
   * runs unchanged; a missing original behaves like core: any logged-in user
   * for a collection, allowed for a field.
   */
  Wrap(
    original: ((args: any) => unknown) | undefined,
    level: "collection" | "field",
    rulesFor: (args: any) => AccessRule[],
  ): Wrapped {
    const run = (args: any) =>
      original ? original(args) : level === "field" || Boolean(args?.req?.user);
    const wrapper: Wrapped = (args: any) => {
      const rules = rulesFor(args);
      if (!rules.length) {
        return run(args);
      }
      if (rules.some((r) => r.effect === "deny")) {
        return false;
      }
      return AccessRules.Restrict(run(args), rules);
    };
    wrapper[ORIGINAL] = { fn: original };
    return wrapper;
  },

  IsWrapped(fn: unknown): boolean {
    return typeof fn === "function" && Boolean((fn as Wrapped)[ORIGINAL]);
  },

  /** The function a rule wrapper replaced (possibly none), or `fn` itself. */
  Unwrap(fn: unknown): ((args: any) => unknown) | undefined {
    if (typeof fn !== "function") {
      return undefined;
    }
    const original = (fn as Wrapped)[ORIGINAL];
    return original ? original.fn : (fn as (args: any) => unknown);
  },

  /**
   * GraphQL declares a required, non-localized field without a read rule or
   * admin condition as always present (core's isFieldNullable). Hiding it
   * later would break GraphQL responses, so rules can't hide such fields.
   */
  IsAlwaysPresentInGraphQL(field: any): boolean {
    return Boolean(
      field?.required &&
      !field.localized &&
      !field.admin?.condition &&
      !AccessRules.Unwrap(field.access?.read),
    );
  },

  /**
   * Checks a rule against a collection config: the parts that don't need the
   * database. Returns error messages (empty when valid).
   */
  Validate(
    rule: Partial<AccessRule>,
    collection: any,
    options: { graphQLEnabled?: boolean } = {},
  ): string[] {
    const errors: string[] = [];
    if (
      rule.collectionSlug &&
      PROTECTED_COLLECTIONS.includes(rule.collectionSlug)
    ) {
      return [
        `Rules can't target "${rule.collectionSlug}": users, roles, API clients and access rules stay as they are, so admins can't be locked out.`,
      ];
    }
    if (!rule.collectionSlug || !collection) {
      return [`Unknown collection "${rule.collectionSlug || ""}".`];
    }
    const operations = RULE_OPERATIONS.filter((op) =>
      op === "readVersions"
        ? Boolean(collection.versions)
        : op === "unlock"
          ? Boolean(collection.auth)
          : true,
    );
    if (!operations.includes(rule.operation as RuleOperation)) {
      errors.push(
        `"${rule.operation}" isn't an operation of "${rule.collectionSlug}". Use one of: ${operations.join(", ")}.`,
      );
    }
    if (rule.effect !== "deny" && rule.effect !== "filter") {
      errors.push(`The effect must be "deny" or "filter".`);
    }
    if (roleIdsOf(rule.roles).includes("admin")) {
      errors.push("Rules can't target the admin role.");
    }
    if (rule.field) {
      if (!RULE_FIELD_OPERATIONS.includes(rule.operation as string)) {
        errors.push(
          `Field rules apply to create, read and update only, not "${rule.operation}".`,
        );
      }
      if (rule.effect === "filter") {
        errors.push("Field rules can only deny: fields can't be filtered.");
      }
      const named = FieldPaths.Find(collection.fields, rule.field);
      if (!named) {
        errors.push(`"${rule.collectionSlug}" has no field "${rule.field}".`);
      } else if (
        rule.operation === "read" &&
        options.graphQLEnabled !== false &&
        AccessRules.IsAlwaysPresentInGraphQL(named.field)
      ) {
        errors.push(
          `"${rule.field}" is required, so GraphQL always returns it and it can't be hidden by a rule. Make the field optional or localized, or give it a read rule in its definition.`,
        );
      }
    }
    if (rule.effect === "filter") {
      if (
        !rule.field &&
        !RULE_FILTER_OPERATIONS.includes(rule.operation as string)
      ) {
        errors.push(
          `"${rule.operation}" accepts "deny" only: filters apply to ${RULE_FILTER_OPERATIONS.join(", ")}.`,
        );
      }
      if (
        !rule.where ||
        typeof rule.where !== "object" ||
        Array.isArray(rule.where) ||
        !Object.keys(rule.where).length
      ) {
        errors.push('A filter rule needs a query in "where".');
      }
    }
    return errors;
  },

  RoleIds: roleIdsOf,
};
