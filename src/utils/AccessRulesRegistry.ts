import {
  FindFilterProblem,
  ACCESS_RULES_SLUG,
  AccessRule,
  AccessRules,
} from "./AccessRules";
import { FieldPaths } from "./FieldPaths";
import { MZingaLogger } from "./MZingaLogger";
import { ReadOrder } from "./TransactionUtils";

const DEFAULT_REFRESH_INTERVAL_MS = 30_000;
const STARTUP_ATTEMPTS = 3;

type Target = {
  owner: any;
  operation: string;
  level: "collection" | "field";
  collection: string;
  field?: string;
};

type Installed = Target & {
  had: boolean;
  original: unknown;
  createdAccess: boolean;
};

const keyOf = (collection: string, operation: string, field?: string | null) =>
  `${collection}|${operation}|${field || ""}`;

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** A stored rule document as the enforcement uses it. */
export const ToAccessRule = (doc: any): AccessRule => ({
  id: doc?.id !== undefined ? String(doc.id) : undefined,
  key: doc?.key,
  description: doc?.description,
  enabled: doc?.enabled !== false,
  collectionSlug: doc?.collectionSlug,
  operation: doc?.operation,
  field: doc?.field || undefined,
  roles: AccessRules.RoleIds(doc?.roles),
  anonymous: doc?.anonymous === true,
  effect: doc?.effect,
  where: doc?.effect === "filter" ? doc?.where : undefined,
});

/**
 * Enforces the `access-rules` collection (decision AC12). Rules are held in
 * memory and refreshed after each change in this process and every
 * `ACCESS_RULES_REFRESH_INTERVAL_MS` (default 30 s) for changes made on other
 * pods.
 *
 * Only the access functions that an enabled rule targets are wrapped, on the
 * live config that core reads on every request; when no rule targets them any
 * more, the original function (or its absence) is put back. Without rules,
 * nothing in the config changes. Local API calls with `overrideAccess` skip
 * access functions, so they skip rules too.
 */
class Registry {
  private rules: AccessRule[] = [];
  /** Rules as last loaded, before validation (Reapply needs the ones that targeted a missing collection). */
  private loaded: AccessRule[] = [];
  private index = new Map<string, AccessRule[]>();
  private installed = new Map<string, Installed>();
  private order = new ReadOrder();
  private warned = new Set<string>();
  private timer: ReturnType<typeof setInterval> | undefined;
  private state: "idle" | "ready" | "failed" = "idle";

  /** Enabled rules currently enforced. */
  Rules(): AccessRule[] {
    return this.rules;
  }

  /** False while the rules couldn't be loaded at startup (readiness probe). */
  IsReady(): boolean {
    return this.state !== "failed";
  }

  /** Rules that restrict this caller on a collection or field operation. */
  Matching(
    collection: string,
    operation: string,
    field: string | undefined,
    user: any,
  ): AccessRule[] {
    const rules = this.index.get(keyOf(collection, operation, field)) || [];
    return rules.filter((rule) => AccessRules.AppliesTo(rule, user));
  }

  /** Number of wrapped access functions (for tests and diagnostics). */
  InstalledCount(): number {
    return this.installed.size;
  }

  private warnOnce(message: string) {
    if (!this.warned.has(message)) {
      this.warned.add(message);
      MZingaLogger.Instance?.warn(`[ACCESS-RULES] ${message}`);
    }
  }

  /**
   * Replaces the rules and updates the wrappers on `config`. Rules that are
   * disabled, target a missing collection or field, or don't validate (for
   * example written to the database directly) are left out and logged.
   */
  SetRules(rules: AccessRule[], config: any): void {
    const collections: any[] = config?.collections || [];
    // Same test as core: any truthy `graphQL.disable` turns GraphQL off.
    const graphQLEnabled = !config?.graphQL?.disable;
    const valid: AccessRule[] = [];
    const targets = new Map<string, Target>();
    for (const rule of rules) {
      if (rule.enabled === false) {
        continue;
      }
      const collection = collections.find(
        (c) => c.slug === rule.collectionSlug,
      );
      const errors = AccessRules.Validate(rule, collection, { graphQLEnabled });
      if (errors.length) {
        this.warnOnce(`Rule "${rule.key}" isn't applied: ${errors.join(" ")}`);
        continue;
      }
      // Saved before this was checked. The rest of the filter still counts.
      const problem =
        rule.effect === "filter" ? FindFilterProblem(rule.where) : null;
      if (problem) {
        this.warnOnce(
          `Rule "${rule.key}" doesn't limit as it should. Correct its filter: ${problem}`,
        );
      }
      valid.push(rule);
      const key = keyOf(rule.collectionSlug, rule.operation, rule.field);
      if (targets.has(key)) {
        continue;
      }
      targets.set(key, {
        owner: rule.field
          ? FieldPaths.Find(collection.fields, rule.field).field
          : collection,
        operation: rule.operation,
        level: rule.field ? "field" : "collection",
        collection: rule.collectionSlug,
        field: rule.field || undefined,
      });
    }
    const index = new Map<string, AccessRule[]>();
    for (const rule of valid) {
      const key = keyOf(rule.collectionSlug, rule.operation, rule.field);
      index.set(key, [...(index.get(key) || []), rule]);
    }
    this.rules = valid;
    this.index = index;
    for (const [key, installed] of Array.from(this.installed.entries())) {
      const target = targets.get(key);
      if (!target || target.owner !== installed.owner) {
        this.restore(key, installed);
      }
    }
    for (const [key, target] of Array.from(targets.entries())) {
      if (!this.installed.has(key)) {
        this.install(key, target);
      }
    }
  }

  private install(key: string, target: Target) {
    const { owner, operation } = target;
    const createdAccess = !owner.access;
    if (createdAccess) {
      owner.access = {};
    }
    const current = owner.access[operation];
    const had = typeof current === "function";
    owner.access[operation] = AccessRules.Wrap(
      had ? AccessRules.Unwrap(current) : undefined,
      target.level,
      (args: any) =>
        this.Matching(
          target.collection,
          operation,
          target.field,
          args?.req?.user,
        ),
    );
    this.installed.set(key, {
      ...target,
      had,
      original: AccessRules.Unwrap(current),
      createdAccess,
    });
  }

  private restore(key: string, installed: Installed) {
    const { owner, operation } = installed;
    if (owner.access) {
      if (installed.had) {
        owner.access[operation] = installed.original;
      } else {
        delete owner.access[operation];
      }
      if (installed.createdAccess && !Object.keys(owner.access).length) {
        delete owner.access;
      }
    }
    this.installed.delete(key);
  }

  /**
   * Applies the last loaded rules again, for collections registered, updated
   * or removed at runtime: the new collection objects get their wrappers at
   * once, not at the next refresh.
   */
  Reapply(config: any): void {
    if (this.state !== "ready") {
      return;
    }
    this.SetRules(this.loaded, config);
  }

  /** Reads the enabled rules from the database. */
  async Load(payload: any, req?: any): Promise<AccessRule[]> {
    if (!payload?.collections?.[ACCESS_RULES_SLUG]) {
      return [];
    }
    const result = await payload.find({
      collection: ACCESS_RULES_SLUG,
      where: { enabled: { equals: true } },
      depth: 0,
      overrideAccess: true,
      pagination: false,
      ...(req ? { req: Object.create(req) } : {}),
    });
    return (result?.docs || []).map(ToAccessRule);
  }

  /** With `req`, reads inside the transaction of that request. */
  async Refresh(payload: any, req?: any): Promise<void> {
    const isNewest = this.order.Begin();
    const rules = await this.Load(payload, req);
    if (!isNewest()) {
      return;
    }
    this.loaded = rules;
    this.SetRules(rules, payload?.config);
    this.state = "ready";
  }

  /**
   * Loads the rules (three attempts), then keeps them fresh. If they can't be
   * loaded at startup, the pod reports not ready until a refresh succeeds;
   * a later failed refresh keeps the last rules.
   */
  async Start(
    payload: any,
    env: { [key: string]: string } = {},
  ): Promise<void> {
    this.Stop();
    for (let attempt = 1; attempt <= STARTUP_ATTEMPTS; attempt++) {
      try {
        await this.Refresh(payload);
        break;
      } catch (error) {
        MZingaLogger.Instance?.error(
          `[ACCESS-RULES] Loading the rules failed (attempt ${attempt}): ${error}`,
        );
        if (attempt === STARTUP_ATTEMPTS) {
          this.state = "failed";
        } else {
          await delay(attempt * 1000);
        }
      }
    }
    const interval =
      Number(env.ACCESS_RULES_REFRESH_INTERVAL_MS) ||
      DEFAULT_REFRESH_INTERVAL_MS;
    this.timer = setInterval(() => {
      this.Refresh(payload).catch((error) =>
        MZingaLogger.Instance?.error(`[ACCESS-RULES] Refresh failed: ${error}`),
      );
    }, interval);
    this.timer.unref?.();
  }

  Stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }

  /** Puts back every original access function (tests). */
  Reset(): void {
    for (const [key, installed] of Array.from(this.installed.entries())) {
      this.restore(key, installed);
    }
    this.rules = [];
    this.loaded = [];
    this.index = new Map();
    this.warned = new Set();
    this.state = "idle";
  }
}

export const AccessRulesRegistry = new Registry();
