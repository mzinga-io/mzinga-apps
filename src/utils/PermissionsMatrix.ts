import type { PayloadRequest, Where } from "mzinga/types";
import { AccessRule, AccessRules, RuleReference } from "./AccessRules";
import { CollectionCatalog, CollectionKind } from "./CollectionCatalog";
import { FieldPaths } from "./FieldPaths";
import { BUILT_IN_ROLES, ROLE_ID_PATTERN, RolesRegistry } from "./RolesRegistry";
import { RolesUtils } from "./RolesUtils";

/** Key of the "no user" column. Can't clash with a role name (they start with a letter). */
export const ANONYMOUS = "_anonymous";

export const COLLECTION_OPERATIONS = [
  "create",
  "read",
  "update",
  "delete",
  "readVersions",
  "unlock",
] as const;
export const FIELD_OPERATIONS = ["create", "read", "update"] as const;

export type CollectionOperation = (typeof COLLECTION_OPERATIONS)[number];
export type FieldOperation = (typeof FIELD_OPERATIONS)[number];

/**
 * - `allowed`, `denied`: the access function returned true or false.
 * - `filtered`: it returned a query; the caller sees or changes only the
 *   matching records (`where`).
 * - `inherit`: a field without its own rule; it follows the collection.
 * - `error`: the access function threw or didn't answer in time.
 */
export type CellResult = "allowed" | "denied" | "filtered" | "inherit" | "error";

export type Cell = {
  result: CellResult;
  where?: Where;
  error?: string;
  /** Access rules that changed the result for this role. */
  restrictedBy?: RuleReference[];
};

/** Cells keyed by role name, plus ANONYMOUS. */
export type Row = Record<string, Cell>;

export type MatrixRole = {
  id: string;
  label: string;
  builtIn: boolean;
  /** False for a role a custom entity uses that doesn't exist in Admin > Roles. */
  known: boolean;
  users: number;
  apiClients: number;
};

export type MatrixField = {
  path: string;
  label: string;
  operations: Partial<Record<FieldOperation, Row>>;
};

export type MatrixCollection = {
  slug: string;
  label: string;
  group?: string;
  kind: CollectionKind;
  operations: Partial<Record<CollectionOperation, Row>>;
  fields: MatrixField[];
};

export type PermissionsMatrixResult = {
  generatedAt: string;
  anonymousKey: typeof ANONYMOUS;
  /** Number of access rules taken into account. */
  rules: number;
  roles: MatrixRole[];
  collections: MatrixCollection[];
};

export type MatrixOptions = {
  /** Only this role (and anonymous). */
  role?: string;
  /** Only this collection. */
  collection?: string;
  /** Access rules to apply on top of the code (default: none). */
  rules?: AccessRule[];
};

/** The user the access functions see for a role column. */
export const SYNTHETIC_USER_ID = "permissions-matrix";

const EVALUATION_TIMEOUT_MS = 2000;

const textOf = (value: unknown, fallback: string): string => {
  if (typeof value === "string" && value) {
    return value;
  }
  if (value && typeof value === "object") {
    const first = (value as any).en || Object.values(value)[0];
    if (typeof first === "string" && first) {
      return first;
    }
  }
  return fallback;
};

const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

export class PermissionsMatrix {
  /** Operations that apply to a collection: versions and auth add their own. */
  static OperationsFor(collection: any): CollectionOperation[] {
    return COLLECTION_OPERATIONS.filter((operation) => {
      if (operation === "readVersions") {
        return Boolean(collection?.versions);
      }
      if (operation === "unlock") {
        return Boolean(collection?.auth);
      }
      return true;
    });
  }

  /**
   * The request an access function sees for a column: the real request with
   * the user replaced by a user that has only `role` (none for anonymous).
   * Roles stay plain strings, as on real users and API clients.
   */
  static CallerRequest(req: PayloadRequest, role?: string): PayloadRequest {
    const fake = Object.create(req);
    const user =
      role === undefined
        ? undefined
        : {
            id: SYNTHETIC_USER_ID,
            collection: "users",
            email: `${SYNTHETIC_USER_ID}@example.invalid`,
            roles: [role],
          };
    Object.defineProperty(fake, "user", {
      value: user,
      enumerable: true,
      writable: true,
    });
    Object.defineProperty(fake, "context", {
      value: {},
      enumerable: true,
      writable: true,
    });
    return fake;
  }

  static ToCell(value: unknown, level: "collection" | "field"): Cell {
    // Core treats any truthy field result as allowed: fields can't filter.
    if (level === "collection" && value && typeof value === "object") {
      return { result: "filtered", where: value as Where };
    }
    return { result: value ? "allowed" : "denied" };
  }

  /**
   * Calls an access function and describes the result. A missing collection
   * function behaves like core's default (any logged-in user); a missing
   * field function follows the collection.
   */
  static async Evaluate(
    access: unknown,
    args: { req: PayloadRequest; [key: string]: unknown },
    level: "collection" | "field",
  ): Promise<Cell> {
    if (typeof access !== "function") {
      if (level === "field") {
        return { result: "inherit" };
      }
      return { result: args.req.user ? "allowed" : "denied" };
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const timeout = new Promise((_, reject) => {
        timer = setTimeout(
          () =>
            reject(new Error(`no result after ${EVALUATION_TIMEOUT_MS} ms`)),
          EVALUATION_TIMEOUT_MS,
        );
      });
      const value = await Promise.race([
        Promise.resolve().then(() => access(args)),
        timeout,
      ]);
      return PermissionsMatrix.ToCell(value, level);
    } catch (error) {
      return { result: "error", error: errorMessage(error) };
    } finally {
      if (timer) {
        clearTimeout(timer);
      }
    }
  }

  /**
   * Applies the rules that restrict this caller to a computed cell: a deny
   * turns it into denied; filters are AND-ed into the query. Cells that are
   * already denied or in error don't change.
   */
  static Restrict(cell: Cell, rules: AccessRule[]): Cell {
    if (!rules.length || cell.result === "denied" || cell.result === "error") {
      return cell;
    }
    const restrictedBy = rules.map(AccessRules.Reference);
    if (rules.some((r) => r.effect === "deny")) {
      return { result: "denied", restrictedBy };
    }
    const value =
      cell.result === "filtered" ? cell.where : true;
    const where = AccessRules.Restrict(value, rules);
    if (where && typeof where === "object") {
      return { result: "filtered", where: where as Where, restrictedBy };
    }
    return { ...cell, restrictedBy };
  }

  /**
   * Built-in roles first, then the roles in the `roles` collection, then
   * roles that custom entity definitions use but nobody created. Each with
   * the number of users and API clients that hold it.
   */
  static async Roles(
    payload: any,
    env: { [key: string]: string } = {},
  ): Promise<MatrixRole[]> {
    const find = async (collection: string): Promise<any[]> => {
      if (!payload?.collections?.[collection]) {
        return [];
      }
      const result = await payload.find({
        collection,
        depth: 0,
        overrideAccess: true,
        pagination: false,
      });
      return result?.docs || [];
    };
    const roleDocs = await find("roles");
    const byId = new Map<string, any>(roleDocs.map((doc) => [doc.id, doc]));
    const known = new Set<string>([
      ...Object.keys(BUILT_IN_ROLES),
      ...Array.from(byId.keys()),
      ...RolesRegistry.Known(env),
    ]);
    const unknown = new Set<string>();
    for (const doc of await find("customEntities")) {
      for (const role of RolesUtils.GetUsedRoles(doc?.jsonDefinition?.json)) {
        if (!known.has(role)) {
          unknown.add(role);
        }
      }
    }
    const custom = Array.from(known)
      .filter((id) => !RolesRegistry.IsBuiltIn(id))
      .sort();
    const ids = [...Object.keys(BUILT_IN_ROLES), ...custom, ...Array.from(unknown).sort()];
    const count = async (collection: string, role: string): Promise<number> => {
      if (!payload?.collections?.[collection]) {
        return 0;
      }
      const result = await payload.count({
        collection,
        where: { roles: { in: [role] } },
        overrideAccess: true,
      });
      return result?.totalDocs || 0;
    };
    return Promise.all(
      ids.map(async (id) => ({
        id,
        label: textOf(byId.get(id)?.label ?? BUILT_IN_ROLES[id]?.label, id),
        builtIn: RolesRegistry.IsBuiltIn(id),
        known: !unknown.has(id),
        users: await count("users", id),
        apiClients: await count("api-clients", id),
      })),
    );
  }

  /**
   * Effective permissions, computed by calling every collection and field
   * access function of the running config as a user with only one role
   * (and as an anonymous caller). Nothing is written.
   */
  static async Compute(
    req: PayloadRequest,
    options: MatrixOptions = {},
    env: { [key: string]: string } = {},
  ): Promise<PermissionsMatrixResult> {
    const { payload } = req;
    const roles = (await PermissionsMatrix.Roles(payload, env)).filter(
      (role) => !options.role || role.id === options.role,
    );
    if (options.role && !roles.length) {
      roles.push({
        id: options.role,
        label: options.role,
        builtIn: false,
        known: false,
        users: 0,
        apiClients: 0,
      });
    }
    const rules = (options.rules || []).filter((r) => r.enabled !== false);
    const callers: { key: string; req: PayloadRequest }[] = [
      { key: ANONYMOUS, req: PermissionsMatrix.CallerRequest(req) },
      ...roles.map((role) => ({
        key: role.id,
        req: PermissionsMatrix.CallerRequest(req, role.id),
      })),
    ];
    const configs: any[] = (payload.config?.collections || []).filter(
      (c: any) => !options.collection || c.slug === options.collection,
    );
    const collections: MatrixCollection[] = [];
    for (const config of configs) {
      const operations: MatrixCollection["operations"] = {};
      for (const operation of PermissionsMatrix.OperationsFor(config)) {
        const row: Row = {};
        for (const caller of callers) {
          // The code's own result (not a rule wrapper), then the given rules.
          const cell = await PermissionsMatrix.Evaluate(
            AccessRules.Unwrap(config.access?.[operation]),
            { req: caller.req, id: undefined, data: undefined },
            "collection",
          );
          row[caller.key] = PermissionsMatrix.Restrict(
            cell,
            rules.filter(
              (rule) =>
                AccessRules.Targets(rule, config.slug, operation) &&
                AccessRules.AppliesTo(rule, caller.req.user),
            ),
          );
        }
        operations[operation] = row;
      }
      const fields: MatrixField[] = [];
      for (const named of FieldPaths.List(config.fields)) {
        const fieldOperations: MatrixField["operations"] = {};
        for (const operation of FIELD_OPERATIONS) {
          const row: Row = {};
          for (const caller of callers) {
            const cell = await PermissionsMatrix.Evaluate(
              AccessRules.Unwrap(named.field.access?.[operation]),
              {
                req: caller.req,
                id: undefined,
                data: undefined,
                doc: undefined,
                siblingData: undefined,
              },
              "field",
            );
            row[caller.key] = PermissionsMatrix.Restrict(
              cell,
              rules.filter(
                (rule) =>
                  AccessRules.Targets(rule, config.slug, operation, named.path) &&
                  AccessRules.AppliesTo(rule, caller.req.user),
              ),
            );
          }
          fieldOperations[operation] = row;
        }
        fields.push({
          path: named.path,
          label: named.label,
          operations: fieldOperations,
        });
      }
      collections.push({
        slug: config.slug,
        label: textOf(config.labels?.plural, config.slug),
        group: config.admin?.group
          ? textOf(config.admin.group, "")
          : undefined,
        kind: CollectionCatalog.KindOf(config.slug),
        operations,
        fields,
      });
    }
    return {
      generatedAt: new Date().toISOString(),
      anonymousKey: ANONYMOUS,
      rules: rules.length,
      roles,
      collections,
    };
  }

  static IsValidRoleName(value: string): boolean {
    return ROLE_ID_PATTERN.test(value);
  }
}
