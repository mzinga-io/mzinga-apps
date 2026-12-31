import { MZingaLogger } from "./MZingaLogger";
import { RetryOptions, RetryStartup } from "./RetryUtils";
import { ReadOrder } from "./TransactionUtils";

/** Global capabilities a role can grant (see the `roles` collection). */
export type RoleCapability =
  | "adminPanel"
  | "contentWrite"
  | "apiKeySelfService"
  | "auditRead"
  | "pipelines";

export type RoleCapabilities = Record<RoleCapability, boolean>;

export type BuiltInRole = {
  label: string;
  description: string;
  capabilities: RoleCapabilities;
};

export const ROLES_SLUG = "roles";

const none: RoleCapabilities = {
  adminPanel: false,
  contentWrite: false,
  apiKeySelfService: false,
  auditRead: false,
  pipelines: false,
};

/**
 * Built-in roles. They are created at startup, can't be edited or deleted,
 * and their capabilities are fixed here, not in the database.
 */
export const BUILT_IN_ROLES: Record<string, BuiltInRole> = {
  admin: {
    label: "Admin",
    description: "Full access, including administration.",
    capabilities: {
      adminPanel: true,
      contentWrite: true,
      apiKeySelfService: false,
      auditRead: true,
      pipelines: true,
    },
  },
  editor: {
    label: "Editor",
    description:
      "Creates, reads, updates and deletes resources (content, forms, custom entity records). No administration.",
    capabilities: {
      adminPanel: true,
      contentWrite: true,
      apiKeySelfService: false,
      auditRead: false,
      pipelines: false,
    },
  },
  "mzinga-owner": {
    label: "Mzinga owner",
    description:
      "Control-plane instance only: manages its own organizations, projects, environments and assets.",
    capabilities: {
      adminPanel: true,
      contentWrite: false,
      apiKeySelfService: false,
      auditRead: false,
      pipelines: false,
    },
  },
  "pipelines-admin": {
    label: "Pipelines Admin",
    description:
      "Manages every pipeline and the credentials pipelines use. No other administration. Only has an effect where pipelines are turned on.",
    capabilities: {
      ...none,
      adminPanel: true,
      pipelines: true,
    },
  },
  public: {
    label: "Public",
    description:
      "Frontend users: read through the API what isn't available anonymously, write nothing, no backoffice.",
    capabilities: { ...none },
  },
  integration: {
    label: "Integration",
    description:
      "Applications and service accounts that load data (for example read models). Access comes from each collection's rules.",
    capabilities: { ...none },
  },
};

/** Lowercase letters, digits and dashes; starts with a letter; 2 to 50 characters. */
export const ROLE_ID_PATTERN = /^[a-z][a-z0-9-]{1,49}$/;

/**
 * The 1.x environment lists, read once by MigrateRolesFromEnvironment. The
 * capability is the one the list granted (null: the list created roles).
 */
export const LEGACY_ROLE_LISTS: Record<string, RoleCapability | null> = {
  PAYLOAD_PUBLIC_ADDITIONAL_ROLES: null,
  PAYLOAD_PUBLIC_ADMIN_PANEL_ROLES: "adminPanel",
  PAYLOAD_PUBLIC_CONTENT_WRITE_ROLES: "contentWrite",
  PAYLOAD_PUBLIC_API_KEY_SELF_SERVICE_ROLES: "apiKeySelfService",
};

/** Built-in roles added after 1.x: the environment lists can't have named them. */
const ROLES_AFTER_1X = ["pipelines-admin"];

const DEFAULT_REFRESH_INTERVAL_MS = 30_000;

type RoleDoc = {
  id: string;
  builtIn?: boolean;
} & Partial<RoleCapabilities>;

const toCapabilities = (doc: Partial<RoleCapabilities>): RoleCapabilities => ({
  adminPanel: doc.adminPanel === true,
  contentWrite: doc.contentWrite === true,
  apiKeySelfService: doc.apiKeySelfService === true,
  auditRead: doc.auditRead === true,
  pipelines: doc.pipelines === true,
});

const parseList = (value: string | undefined): string[] =>
  Array.from(
    new Set(
      (value || "")
        .split(",")
        .map((r) => r.trim())
        .filter(Boolean),
    ),
  );

/**
 * In-memory view of the `roles` collection, so access checks stay synchronous
 * and don't query the database on every request. Built-in roles are always
 * known. Custom roles are loaded at startup, reloaded after every change in
 * this process, and every `ROLES_REFRESH_INTERVAL_MS` (default 30 s) to pick
 * up changes made by other pods.
 */
class Registry {
  private custom = new Map<string, RoleCapabilities>();
  private timer: ReturnType<typeof setInterval> | undefined;
  private order = new ReadOrder();

  /** Every role a user or a definition may refer to. */
  Known(): string[] {
    return Array.from(
      new Set([
        ...Object.keys(BUILT_IN_ROLES),
        ...Array.from(this.custom.keys()),
      ]),
    );
  }

  IsKnown(role: string): boolean {
    return this.Known().includes(role);
  }

  IsBuiltIn(role: string): boolean {
    return Object.prototype.hasOwnProperty.call(BUILT_IN_ROLES, role);
  }

  /** Built-in roles that have the capability. */
  BuiltInWith(capability: RoleCapability): string[] {
    return Object.entries(BUILT_IN_ROLES)
      .filter(([, role]) => role.capabilities[capability])
      .map(([id]) => id);
  }

  /** Custom roles (from the collection) that have the capability. */
  CustomWith(capability: RoleCapability): string[] {
    return Array.from(this.custom.entries())
      .filter(([, capabilities]) => capabilities[capability])
      .map(([id]) => id);
  }

  /** Replaces the custom roles; used after loading and in tests. */
  SetCustomRoles(docs: RoleDoc[]): void {
    this.custom = new Map(
      docs
        .filter((doc) => doc?.id && !this.IsBuiltIn(doc.id))
        .map((doc) => [doc.id, toCapabilities(doc)]),
    );
  }

  /** With `req`, reads inside the transaction of that request. */
  async Refresh(payload: any, req?: any): Promise<void> {
    if (!payload?.collections?.[ROLES_SLUG]) {
      return;
    }
    const isNewest = this.order.Begin();
    const result = await payload.find({
      collection: ROLES_SLUG,
      depth: 0,
      overrideAccess: true,
      pagination: false,
      ...(req ? { req: Object.create(req) } : {}),
    });
    if (isNewest()) {
      this.SetCustomRoles(result?.docs || []);
    }
  }

  /**
   * Creates the built-in roles when they're missing and restores their fixed
   * values, with the texts in every language: nobody can edit them to add one.
   * Idempotent.
   */
  async Seed(payload: any): Promise<void> {
    if (!payload?.collections?.[ROLES_SLUG]) {
      return;
    }
    const existing = await payload.find({
      collection: ROLES_SLUG,
      depth: 0,
      overrideAccess: true,
      pagination: false,
    });
    const byId = new Map<string, any>(
      (existing?.docs || []).map((doc: any) => [doc.id, doc]),
    );
    const context = { rolesSeed: true };
    for (const [id, role] of Object.entries(BUILT_IN_ROLES)) {
      const data = {
        label: role.label,
        description: role.description,
        builtIn: true,
        ...role.capabilities,
      };
      const doc = byId.get(id);
      if (!doc) {
        await payload.create({
          collection: ROLES_SLUG,
          data: { id, ...data },
          overrideAccess: true,
          context,
        });
        MZingaLogger.Instance?.info(`[ROLES] Created built-in role "${id}"`);
      } else if (
        doc.builtIn !== true ||
        // A capability added later is missing in the record, the same as false.
        Object.entries(role.capabilities).some(
          ([k, v]) => (doc[k] === true) !== v,
        )
      ) {
        if (doc.builtIn !== true) {
          MZingaLogger.Instance?.warn(
            `[ROLES] The custom role "${id}" is now a built-in role and has its capabilities: ${Object.entries(
              role.capabilities,
            )
              .filter(([, granted]) => granted)
              .map(([capability]) => capability)
              .join(", ")}. Check who has it.`,
          );
        }
        await payload.update({
          collection: ROLES_SLUG,
          id,
          data,
          overrideAccess: true,
          context,
        });
      }
    }
    await this.seedTexts(payload, context);
  }

  /** The same texts in each language that has none, or an older text. */
  private async seedTexts(payload: any, context: object): Promise<void> {
    const { localization } = payload.config ?? {};
    if (!localization) {
      return;
    }
    const { docs } = await payload.find({
      collection: ROLES_SLUG,
      where: { id: { in: Object.keys(BUILT_IN_ROLES) } },
      locale: "all",
      depth: 0,
      overrideAccess: true,
      pagination: false,
    });
    for (const doc of docs) {
      const { label, description } = BUILT_IN_ROLES[doc.id];
      for (const locale of localization.localeCodes) {
        if (
          doc.label?.[locale] !== label ||
          doc.description?.[locale] !== description
        ) {
          await payload.update({
            collection: ROLES_SLUG,
            id: doc.id,
            data: { label, description },
            locale,
            depth: 0,
            overrideAccess: true,
            context,
          });
        }
      }
    }
  }

  /**
   * Seeds, loads, and keeps the registry fresh. Call once at startup. Seeding
   * and loading are retried: on a fresh database the first writes can fail
   * while MongoDB still builds indexes.
   */
  async Start(
    payload: any,
    env: { [key: string]: string } = {},
    retry: RetryOptions = {},
  ): Promise<void> {
    await RetryStartup(
      "[ROLES] Seeding and loading the roles",
      async () => {
        await this.Seed(payload);
        await this.Refresh(payload);
      },
      retry,
    );
    const stillSet = Object.keys(LEGACY_ROLE_LISTS).filter(
      (name) => parseList(env[name]).length,
    );
    if (stillSet.length) {
      MZingaLogger.Instance?.warn(
        `[ROLES] ${stillSet.join(", ")} ${stillSet.length > 1 ? "are" : "is"} no longer read: roles and their capabilities are managed in Admin > Roles (copied from the environment once, at the upgrade to apps 2.0). Remove ${stillSet.length > 1 ? "them" : "it"}.`,
      );
    }
    this.Stop();
    const interval =
      Number(env.ROLES_REFRESH_INTERVAL_MS) || DEFAULT_REFRESH_INTERVAL_MS;
    this.timer = setInterval(() => {
      this.Refresh(payload).catch((error) =>
        MZingaLogger.Instance?.error(`[ROLES] Refresh failed: ${error}`),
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
}

export const RolesRegistry = new Registry();

/**
 * Copies the 1.x role lists from the environment into the `roles` collection
 * (M2-1, once, at the upgrade to apps 2.0): creates the custom roles they
 * name and turns on the capability each list granted. Built-in roles keep
 * their fixed capabilities; a list that left one out is reported, as that
 * can't be expressed any more. Returns a summary.
 */
export const MigrateRolesFromEnvironment = async (
  payload: any,
  env: { [key: string]: string | undefined },
): Promise<string> => {
  if (!payload?.collections?.[ROLES_SLUG]) {
    return "no roles collection";
  }
  const grants = new Map<string, Set<RoleCapability>>();
  const warnings: string[] = [];
  for (const [name, capability] of Object.entries(LEGACY_ROLE_LISTS)) {
    const listed = parseList(env[name]);
    if (!listed.length) {
      continue;
    }
    for (const id of listed) {
      if (RolesRegistry.IsBuiltIn(id)) {
        if (capability && !BUILT_IN_ROLES[id].capabilities[capability]) {
          warnings.push(
            `${name} gave the built-in role ${id} ${capability}, which it doesn't have in apps 2.0: create a custom role with ${capability} and give it to those users`,
          );
        }
        continue;
      }
      const set = grants.get(id) || new Set<RoleCapability>();
      if (capability) {
        set.add(capability);
      }
      grants.set(id, set);
    }
    if (capability) {
      const left = RolesRegistry.BuiltInWith(capability).filter(
        (id) => !listed.includes(id) && !ROLES_AFTER_1X.includes(id),
      );
      if (left.length) {
        warnings.push(
          `${name} left out ${left.join(", ")}, which keep ${capability} in apps 2.0`,
        );
      }
    }
  }
  const existing = await payload.find({
    collection: ROLES_SLUG,
    depth: 0,
    overrideAccess: true,
    pagination: false,
  });
  const byId = new Map<string, any>(
    (existing?.docs || []).map((doc: any) => [doc.id, doc]),
  );
  const context = { rolesSeed: true };
  let created = 0;
  let updated = 0;
  for (const [id, capabilities] of Array.from(grants.entries())) {
    if (!ROLE_ID_PATTERN.test(id)) {
      warnings.push(
        `can't create role "${id}": use lowercase letters, digits and dashes`,
      );
      continue;
    }
    const granted = Object.fromEntries(
      Array.from(capabilities).map((c) => [c, true]),
    );
    const doc = byId.get(id);
    if (!doc) {
      await payload.create({
        collection: ROLES_SLUG,
        data: { id, label: id, ...none, ...granted },
        overrideAccess: true,
        context,
      });
      created++;
    } else if (Array.from(capabilities).some((c) => doc[c] !== true)) {
      await payload.update({
        collection: ROLES_SLUG,
        id,
        data: granted,
        overrideAccess: true,
        context,
      });
      updated++;
    }
  }
  for (const warning of warnings) {
    MZingaLogger.Instance?.warn(`[ROLES] ${warning}`);
  }
  await RolesRegistry.Refresh(payload);
  return `${created} role(s) created, ${updated} updated${warnings.length ? `, ${warnings.length} warning(s)` : ""}`;
};
