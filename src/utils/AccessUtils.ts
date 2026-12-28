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
 * accounts. `pipelines-admin` manages every pipeline and nothing else. Custom
 * roles are records in the `roles` collection.
 */
export const Roles = {
  Admin: "admin",
  Editor: "editor",
  Public: "public",
  MzingaOwner: "mzinga-owner",
  Integration: "integration",
  PipelinesAdmin: "pipelines-admin",
};

export const HasAnyRole = (
  user: Partial<User> | undefined,
  roles: string[],
): boolean => {
  return Boolean(user?.roles?.some((r) => roles.includes(r)));
};

/** Manages pipelines and has no other role. */
export const IsOnlyPipelinesAdmin = (
  user: object | null | undefined,
): boolean => {
  const { roles: value } = (user || {}) as { roles?: unknown };
  const roles = Array.isArray(value) ? value : [];
  return (
    roles.length > 0 && roles.every((role) => role === Roles.PipelinesAdmin)
  );
};

/**
 * Roles with a capability: the built-in roles that have it, plus the custom
 * roles from the `roles` collection that have it.
 */
const rolesWith = (capability: RoleCapability): string[] =>
  Array.from(
    new Set([
      ...RolesRegistry.BuiltInWith(capability),
      ...RolesRegistry.CustomWith(capability),
    ]),
  );

export class AccessUtils {
  /** Roles that can write resources: `contentWrite` roles (built-in: `admin`, `editor`). */
  static GetContentWriteRoles(): string[] {
    return rolesWith("contentWrite");
  }

  /**
   * Roles whose users can enable, disable and change their own API key (when
   * user API keys are on): `apiKeySelfService` roles (none built-in).
   */
  static GetAPIKeySelfServiceRoles(): string[] {
    return rolesWith("apiKeySelfService");
  }

  /** Roles that can open the admin panel: `adminPanel` roles (built-in: `admin`, `editor`, `mzinga-owner`, `pipelines-admin`). */
  static GetAdminPanelRoles(): string[] {
    return rolesWith("adminPanel");
  }

  /** Roles that can read the audit log besides `admin`: `auditRead` roles. */
  static GetAuditReadRoles(): string[] {
    return rolesWith("auditRead");
  }

  /**
   * Roles that can work with pipelines: `pipelines` roles (built-in: `admin`,
   * `pipelines-admin`). Custom roles only reach the pipelines they own.
   */
  static GetPipelineRoles(): string[] {
    return rolesWith("pipelines");
  }

  /** Every pipeline: `admin` and `pipelines-admin`, never a custom role (K10, K11). */
  GetIsPipelinesAdmin: Access<any, User> = ({ req: { user } }) => {
    return HasAnyRole(user, [Roles.Admin, Roles.PipelinesAdmin]);
  };

  /** Can create pipelines: any role with the `pipelines` capability. */
  GetCanUsePipelines: Access<any, User> = ({ req: { user } }) => {
    return HasAnyRole(user, AccessUtils.GetPipelineRoles());
  };

  /**
   * Existing pipelines and pipeline credentials: all of them for `admin` and
   * `pipelines-admin`, the ones they own for custom roles with the
   * `pipelines` capability, none for everyone else.
   */
  GetIsPipelinesAdminOrOwnerAccess({ req: { user } }) {
    if (HasAnyRole(user, [Roles.Admin, Roles.PipelinesAdmin])) {
      return true;
    }
    if (!HasAnyRole(user, AccessUtils.GetPipelineRoles())) {
      return false;
    }
    return { owner: { equals: user.id } };
  }

  GetIsAdmin: Access<any, User> = ({ req: { user } }) => {
    return user?.roles?.includes("admin");
  };

  /** Staff: any of the content write roles (by default `admin`, `editor`). */
  GetIsStaff: Access<any, User> = ({ req: { user } }) => {
    return HasAnyRole(user, AccessUtils.GetContentWriteRoles());
  };

  GetIsStaffFieldLevelAccess: FieldAccess<{ id: string }, unknown, User> = ({
    req: { user },
  }) => {
    return HasAnyRole(user, AccessUtils.GetContentWriteRoles());
  };

  GetCanAccessAdminPanel = ({ req: { user } }): boolean => {
    return HasAnyRole(user, AccessUtils.GetAdminPanelRoles());
  };

  GetIsAdminFieldLevelAccess: FieldAccess<{ id: string }, unknown, User> = ({
    req: { user },
  }) => {
    return user?.roles?.includes("admin");
  };

  /**
   * API key fields: admins for any user; users with a self-service role
   * (`apiKeySelfService`) for their own user only.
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
    return HasAnyRole(user, AccessUtils.GetAPIKeySelfServiceRoles());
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
    customAccessIsAdminOnly?: CollectionConfig["access"],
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
    customAccessIsAdminOrSelf?: CollectionConfig["access"],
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
    customAccessIsAdminOrBy?: CollectionConfig["access"],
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
    return HasAnyRole(user, [Roles.Admin, Roles.MzingaOwner]);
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
    customAccessIsAdminOrSelfFieldLevel?: FieldBase["access"],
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
   * Writes on resources: staff only (`contentWrite` roles,
   * default `admin,editor`). `public` is the frontend role: it reads through
   * the API and never writes resources.
   */
  GetEdit(
    customAccessEdit?: CollectionConfig["access"],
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
        if (HasAnyRole(user, AccessUtils.GetContentWriteRoles())) {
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
    customAccess?: CollectionConfig["access"],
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
