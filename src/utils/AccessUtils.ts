import type { FieldBase } from "mzinga/dist/fields/config/types";
import type {
  Access,
  CollectionConfig,
  FieldAccess,
  Where,
} from "mzinga/types";
import { User } from "../collections/Users";
import { RoleCapability, RolesRegistry } from "./RolesRegistry";

/**
 * Built-in roles (see RolesRegistry for their capabilities). `editor` manages
 * resources (content, forms, custom entity records) but not administration.
 * `mzinga-owner` manages its own tenants through the Owners collections on the
 * control-plane instance. `integration` is for applications and service
 * accounts. Custom roles are records in the `roles` collection.
 */
export const Roles = {
  Admin: "admin",
  Editor: "editor",
  Public: "public",
  MzingaOwner: "mzinga-owner",
  Integration: "integration",
};

// Same lookup as ConfigLoader.LoadEnv, which can't be imported here without a
// circular import through utils/index.
const loadEnv = (): { [key: string]: string } => {
  const _w = typeof window !== "undefined" ? window : process;
  return (_w as any)._env_ || (_w as any).env || {};
};

const hasAnyRole = (user: Partial<User> | undefined, roles: string[]) => {
  return Boolean(user?.roles?.some((r) => roles.includes(r)));
};

/**
 * Roles with a capability: the built-in roles that have it (or, while it's
 * set, the deprecated environment list that overrides them), plus the custom
 * roles from the `roles` collection that have it.
 */
const rolesWith = (
  capability: RoleCapability,
  envValue: string | undefined,
): string[] => {
  const base = AccessUtils.ParseRoles(
    envValue,
    RolesRegistry.BuiltInWith(capability),
  );
  return Array.from(new Set([...base, ...RolesRegistry.CustomWith(capability)]));
};

export class AccessUtils {
  /**
   * Parses a comma-separated role list: trims values, drops empty ones and
   * duplicates. Returns `fallback` when the value is missing or empty.
   */
  static ParseRoles(value: string | undefined, fallback: string[]): string[] {
    const roles = (value || "")
      .split(",")
      .map((r) => r.trim())
      .filter(Boolean);
    return roles.length ? Array.from(new Set(roles)) : fallback;
  }

  /**
   * Roles that can write resources: `contentWrite` roles (built-in: `admin`,
   * `editor`). `PAYLOAD_PUBLIC_CONTENT_WRITE_ROLES` (deprecated) replaces the
   * built-in list while it's set.
   */
  static GetContentWriteRoles(): string[] {
    return rolesWith(
      "contentWrite",
      loadEnv().PAYLOAD_PUBLIC_CONTENT_WRITE_ROLES,
    );
  }

  /**
   * Roles whose users can enable, disable and change their own API key:
   * `apiKeySelfService` roles (none built-in: only admins manage API keys).
   * `PAYLOAD_PUBLIC_API_KEY_SELF_SERVICE_ROLES` (deprecated) still applies.
   */
  static GetAPIKeySelfServiceRoles(): string[] {
    return rolesWith(
      "apiKeySelfService",
      loadEnv().PAYLOAD_PUBLIC_API_KEY_SELF_SERVICE_ROLES,
    );
  }

  /**
   * Roles that can open the admin panel: `adminPanel` roles (built-in:
   * `admin`, `editor`, `mzinga-owner`). `PAYLOAD_PUBLIC_ADMIN_PANEL_ROLES`
   * (deprecated) replaces the built-in list while it's set.
   */
  static GetAdminPanelRoles(): string[] {
    return rolesWith("adminPanel", loadEnv().PAYLOAD_PUBLIC_ADMIN_PANEL_ROLES);
  }

  /** Roles that can read the audit log besides `admin`: `auditRead` roles. */
  static GetAuditReadRoles(): string[] {
    return rolesWith("auditRead", undefined);
  }

  GetIsAdmin: Access<any, User> = ({ req: { user } }) => {
    return user?.roles?.includes("admin");
  };

  /** Staff: any of the content write roles (by default `admin`, `editor`). */
  GetIsStaff: Access<any, User> = ({ req: { user } }) => {
    return hasAnyRole(user, AccessUtils.GetContentWriteRoles());
  };

  GetIsStaffFieldLevelAccess: FieldAccess<{ id: string }, unknown, User> = ({
    req: { user },
  }) => {
    return hasAnyRole(user, AccessUtils.GetContentWriteRoles());
  };

  GetCanAccessAdminPanel = ({ req: { user } }): boolean => {
    return hasAnyRole(user, AccessUtils.GetAdminPanelRoles());
  };

  GetIsAdminFieldLevelAccess: FieldAccess<{ id: string }, unknown, User> = ({
    req: { user },
  }) => {
    return user?.roles?.includes("admin");
  };

  /**
   * API key fields: admins for any user; users with a self-service role
   * (`PAYLOAD_PUBLIC_API_KEY_SELF_SERVICE_ROLES`) for their own user only.
   */
  GetCanManageAPIKeyFieldLevelAccess: FieldAccess<
    { id: string },
    unknown,
    User
  > = ({ req: { user }, id }) => {
    if (user?.roles?.includes(Roles.Admin)) {
      return true;
    }
    if (!user || id === undefined || String(user.id) !== String(id)) {
      return false;
    }
    return hasAnyRole(user, AccessUtils.GetAPIKeySelfServiceRoles());
  };

  GetIsAdminOrSelfAccess({ req: { user } }) {
    if (user) {
      if (user.roles?.includes("admin")) {
        return true;
      }
      return {
        id: {
          equals: user.id,
        },
      };
    }
    return false;
  }

  GetIsAdminOrByAccess({ req: { user } }) {
    if (user) {
      if (user.roles?.includes("admin")) {
        return true;
      }
      return {
        by: {
          equals: user.id,
        },
      };
    }
    return false;
  }

  GetIsAdminOrSelfFieldLevelAccess: FieldAccess = ({ req: { user }, id }) => {
    if (user?.roles?.includes("admin")) {
      return true;
    }
    return user?.id === id;
  };

  GetIsAdminOnly(
    customAccessIsAdminOnly?: CollectionConfig["access"]
  ): CollectionConfig["access"] {
    return {
      create: this.GetIsAdmin,
      read: this.GetIsAdmin,
      update: this.GetIsAdmin,
      delete: this.GetIsAdmin,
      ...customAccessIsAdminOnly,
    };
  }
  GetIsAdminOrSelf(
    customAccessIsAdminOrSelf?: CollectionConfig["access"]
  ): CollectionConfig["access"] {
    return {
      create: this.GetIsAdmin,
      read: this.GetIsAdminOrSelfAccess,
      readVersions: this.GetIsAdminOrSelfAccess,
      update: this.GetIsAdminOrSelfAccess,
      delete: this.GetIsAdminOrSelfAccess,
      ...customAccessIsAdminOrSelf,
    };
  }
  GetIsAdminOrBy(
    customAccessIsAdminOrBy?: CollectionConfig["access"]
  ): CollectionConfig["access"] {
    return {
      create: this.GetIsAdminOrByAccess,
      read: this.GetIsAdminOrByAccess,
      readVersions: this.GetIsAdminOrByAccess,
      update: this.GetIsAdminOrByAccess,
      delete: this.GetIsAdminOrByAccess,
      unlock: this.GetIsAdmin,
      ...customAccessIsAdminOrBy,
    };
  }
  /**
   * Owners collections: admins see everything, `mzinga-owner` users see the
   * records they own (`by`), everyone else nothing.
   */
  GetIsAdminOrOwnerByAccess({ req: { user } }) {
    if (!user) {
      return false;
    }
    if (user.roles?.includes(Roles.Admin)) {
      return true;
    }
    if (!user.roles?.includes(Roles.MzingaOwner)) {
      return false;
    }
    return {
      by: {
        equals: user.id,
      },
    };
  }
  GetIsAdminOrOwner: Access<any, User> = ({ req: { user } }) => {
    return hasAnyRole(user, [Roles.Admin, Roles.MzingaOwner]);
  };
  GetIsAdminOrOwnerBy(
    customAccessIsAdminOrOwnerBy?: CollectionConfig["access"],
  ): CollectionConfig["access"] {
    return {
      create: this.GetIsAdminOrOwner,
      read: this.GetIsAdminOrOwnerByAccess,
      readVersions: this.GetIsAdminOrOwnerByAccess,
      update: this.GetIsAdminOrOwnerByAccess,
      delete: this.GetIsAdminOrOwnerByAccess,
      unlock: this.GetIsAdmin,
      ...customAccessIsAdminOrOwnerBy,
    };
  }
  GetIsAdminOrSelfFieldLevel(
    customAccessIsAdminOrSelfFieldLevel?: FieldBase["access"]
  ): FieldBase["access"] {
    return {
      read: this.GetIsAdminOrSelfFieldLevelAccess,
      create: this.GetIsAdminFieldLevelAccess,
      update: this.GetIsAdminFieldLevelAccess,
      ...customAccessIsAdminOrSelfFieldLevel,
    };
  }
  IsEnabledIfAuth(user?: User | Partial<User>): boolean {
    return Boolean(user);
  }
  /**
   * Writes on resources: staff only (`PAYLOAD_PUBLIC_CONTENT_WRITE_ROLES`,
   * default `admin,editor`). `public` is the frontend role: it reads through
   * the API and never writes resources.
   */
  GetEdit(
    customAccessEdit?: CollectionConfig["access"]
  ): CollectionConfig["access"] {
    return {
      create: this.GetIsStaff,
      update: this.GetIsStaff,
      delete: this.GetIsStaff,
      ...customAccessEdit,
    };
  }
  /**
   * Read access for collections with drafts: staff see everything (drafts
   * included), other logged-in users see published records, anonymous users
   * see published records that also match `anonymousWheres`.
   */
  GetReadPublished(
    anonymousWheres: (Where | Function)[] = [],
    customAccess?: CollectionConfig["access"],
  ): CollectionConfig["access"] {
    return {
      read: (args) => {
        const { user } = args.req;
        if (hasAnyRole(user, AccessUtils.GetContentWriteRoles())) {
          return true;
        }
        const published = this.GetPublishedStatusWhere();
        if (user) {
          return published;
        }
        return {
          and: [published].concat(
            anonymousWheres.map((w) => (typeof w === "function" ? w() : w)),
          ),
        };
      },
      readVersions: this.GetIsStaff,
      ...customAccess,
    };
  }
  GetReadAll(): CollectionConfig["access"] {
    return {
      read: () => true,
    };
  }
  GetPublishedStatusWhere(): Where {
    return {
      _status: {
        equals: "published",
      },
    };
  }
  GetPublishDateWhere(): Function {
    return () => {
      return {
        publishDate: {
          less_than: new Date().toJSON(),
        },
      };
    };
  }
  GetIsPrivateWhere(): Where {
    return {
      or: [
        {
          isPrivate: {
            exists: true,
            equals: false,
          },
        },
        {
          isPrivate: {
            exists: false,
          },
        },
      ],
    };
  }

  GetReadWithWheres(
    wheres: (Where | Function)[],
    customAccess?: CollectionConfig["access"]
  ): CollectionConfig["access"] {
    return {
      read: ({ req: { user } }) => {
        if (user) {
          return true;
        }
        const expandedWheres = wheres.map((w) => {
          if (typeof w === "function") {
            return w();
          }
          return w;
        });
        return {
          and: expandedWheres,
        };
      },
      ...customAccess,
    };
  }

  AdminOrMineFilterOptions({ user }) {
    if (user?.roles?.includes("admin")) {
      return true;
    }
    return {
      by: {
        equals: user?.id,
      },
    };
  }
}
