import { MZingaLogger } from "./MZingaLogger";
import { RetryOptions, RetryStartup } from "./RetryUtils";

/** Global capabilities a role can grant (see the `roles` collection). */
export type RoleCapability =
  | "adminPanel"
  | "contentWrite"
  | "apiKeySelfService"
  | "auditRead";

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

  /** Every role a user or a definition may refer to. */
  Known(env: { [key: string]: string } = {}): string[] {
    return Array.from(
      new Set([
        ...Object.keys(BUILT_IN_ROLES),
        ...Array.from(this.custom.keys()),
        // Until the startup seed has copied them into the collection.
        ...parseList(env.PAYLOAD_PUBLIC_ADDITIONAL_ROLES),
      ]),
    );
  }

  IsKnown(role: string, env: { [key: string]: string } = {}): boolean {
    return this.Known(env).includes(role);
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

  async Refresh(payload: any): Promise<void> {
    if (!payload?.collections?.[ROLES_SLUG]) {
      return;
    }
    const result = await payload.find({
      collection: ROLES_SLUG,
      depth: 0,
      overrideAccess: true,
      pagination: false,
    });
    this.SetCustomRoles(result?.docs || []);
  }

  /**
   * Creates the built-in roles and the roles listed in
   * PAYLOAD_PUBLIC_ADDITIONAL_ROLES when they're missing, and restores the
   * built-in roles' fixed values. Idempotent.
   */
  async Seed(payload: any, env: { [key: string]: string } = {}): Promise<void> {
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
        Object.entries(role.capabilities).some(([k, v]) => doc[k] !== v)
      ) {
        await payload.update({
          collection: ROLES_SLUG,
          id,
          data,
          overrideAccess: true,
          context,
        });
      }
    }
    for (const id of parseList(env.PAYLOAD_PUBLIC_ADDITIONAL_ROLES)) {
      if (this.IsBuiltIn(id) || byId.has(id)) {
        continue;
      }
      if (!ROLE_ID_PATTERN.test(id)) {
        MZingaLogger.Instance?.warn(
          `[ROLES] Can't create role "${id}" from PAYLOAD_PUBLIC_ADDITIONAL_ROLES: use lowercase letters, digits and dashes`,
        );
        continue;
      }
      await payload.create({
        collection: ROLES_SLUG,
        data: { id, label: id, ...none },
        overrideAccess: true,
        context,
      });
      MZingaLogger.Instance?.info(
        `[ROLES] Created role "${id}" from PAYLOAD_PUBLIC_ADDITIONAL_ROLES`,
      );
    }
    if (parseList(env.PAYLOAD_PUBLIC_ADDITIONAL_ROLES).length) {
      MZingaLogger.Instance?.warn(
        "[ROLES] PAYLOAD_PUBLIC_ADDITIONAL_ROLES is deprecated: manage roles in Admin > Roles. It will be removed in Mzinga 2.0.",
      );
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
        await this.Seed(payload, env);
        await this.Refresh(payload);
      },
      retry,
    );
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
