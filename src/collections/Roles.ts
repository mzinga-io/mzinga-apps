import { SECOND_STEP_ROLE_FIELD } from "../secondStep/SecondStepModel";
import { APIError } from "mzinga/errors";
import type { CollectionConfig } from "mzinga/types";
import { AccessUtils } from "../utils/AccessUtils";
import { MZingaLogger } from "../utils/MZingaLogger";
import { RolesUtils } from "../utils/RolesUtils";
import {
  ROLE_ID_PATTERN,
  ROLES_SLUG,
  RolesRegistry,
} from "../utils/RolesRegistry";
import { RefreshWithChange } from "../utils/TransactionUtils";
import { Slugs } from "./Slugs";
import { HelpField, HelpInList } from "../components/HelpLink";

const access = new AccessUtils();

const isSeeding = (req: any): boolean => req?.context?.rolesSeed === true;

const refreshRegistry = ({ req }) =>
  RefreshWithChange(RolesRegistry, req, (error) =>
    MZingaLogger.Instance?.error(`[ROLES] Refresh failed: ${error}`),
  );

/**
 * Collections whose records refer to roles, checked before a role is deleted.
 * Each returns how many records still use the role.
 */
export const RoleUsages: {
  label: string;
  count: (payload: any, role: string) => Promise<number>;
}[] = [
  {
    label: "users",
    count: async (payload, role) => {
      const result = await payload.find({
        collection: Slugs.Users,
        where: { roles: { in: [role] } },
        depth: 0,
        limit: 1,
        overrideAccess: true,
      });
      return result?.totalDocs || 0;
    },
  },
  {
    label: "API clients",
    count: async (payload, role) => {
      if (!payload.collections?.[Slugs.ApiClients]) {
        return 0;
      }
      const result = await payload.find({
        collection: Slugs.ApiClients,
        where: { roles: { in: [role] } },
        depth: 0,
        limit: 1,
        overrideAccess: true,
      });
      return result?.totalDocs || 0;
    },
  },
  {
    label: "access rules",
    count: async (payload, role) => {
      if (!payload.collections?.[Slugs.AccessRules]) {
        return 0;
      }
      const result = await payload.find({
        collection: Slugs.AccessRules,
        where: { roles: { in: [role] } },
        depth: 0,
        limit: 1,
        overrideAccess: true,
      });
      return result?.totalDocs || 0;
    },
  },
  {
    label: "custom entity definitions",
    count: async (payload, role) => {
      if (!payload.collections?.[Slugs.CustomEntities]) {
        return 0;
      }
      const result = await payload.find({
        collection: Slugs.CustomEntities,
        depth: 0,
        overrideAccess: true,
        pagination: false,
      });
      return (result?.docs || []).filter((doc: any) =>
        RolesUtils.GetUsedRoles(doc?.jsonDefinition?.json).includes(role),
      ).length;
    },
  },
];

/**
 * Roles as records (decision AC10). The document ID is the role name, so the
 * values stored on users (`roles: ["admin"]`) and in custom entity
 * `accessByRoles` stay plain strings. Built-in roles (see RolesRegistry) are
 * created at startup and can't be changed or deleted; admins manage custom
 * roles from the API and the backoffice.
 */
const Roles: CollectionConfig = {
  slug: ROLES_SLUG,
  admin: {
    components: { BeforeListTable: [HelpInList("roles")] },
    useAsTitle: "label",
    defaultColumns: ["label", "id", "builtIn", "adminPanel", "contentWrite"],
    group: "Admin",
    description:
      "Built-in roles can't be changed or deleted. A role that is still assigned or used in a custom entity can't be deleted.",
  },
  // Admins only, for reading too (same rule as users and API clients, minus
  // the own-record case, which doesn't apply to roles).
  access: access.GetIsAdminOnly(),
  hooks: {
    beforeChange: [
      ({ data, operation, originalDoc, req }) => {
        if (isSeeding(req)) {
          return data;
        }
        if (operation === "update" && originalDoc?.builtIn) {
          // Only whether it needs a second step at login: that isn't a right.
          const changed = Object.keys(data).filter(
            (field) =>
              !["updatedAt", "createdAt", SECOND_STEP_ROLE_FIELD].includes(
                field,
              ) &&
              JSON.stringify(data[field] ?? null) !==
                JSON.stringify(originalDoc[field] ?? null),
          );
          if (changed.length) {
            throw new APIError(
              "Built-in roles can't be changed. Only whether they need a second step at login can.",
              403,
            );
          }
          return data;
        }
        if (operation === "create" && RolesRegistry.IsBuiltIn(data?.id)) {
          throw new APIError(`"${data.id}" is a built-in role.`, 409);
        }
        return { ...data, builtIn: false };
      },
    ],
    beforeDelete: [
      async ({ id, req }) => {
        if (RolesRegistry.IsBuiltIn(String(id))) {
          throw new APIError("Built-in roles can't be deleted.", 403);
        }
        const used: string[] = [];
        for (const usage of RoleUsages) {
          const count = await usage.count(req.payload, String(id));
          if (count > 0) {
            used.push(`${count} ${usage.label}`);
          }
        }
        if (used.length) {
          throw new APIError(
            `The role "${id}" is still used by ${used.join(", ")}. Remove it from them first.`,
            409,
          );
        }
      },
    ],
    afterChange: [refreshRegistry],
    afterDelete: [refreshRegistry],
  },
  fields: [
    HelpField("roles"),
    {
      name: "id",
      label: "Name",
      type: "text",
      required: true,
      admin: {
        description:
          "Used in users, API clients and custom entity access rules. Lowercase letters, digits and dashes. Can't be changed later.",
      },
      access: {
        update: () => false,
      },
      validate: (value: unknown) =>
        typeof value === "string" && ROLE_ID_PATTERN.test(value)
          ? true
          : "Use 2 to 50 lowercase letters, digits and dashes, starting with a letter.",
    },
    {
      name: "label",
      type: "text",
      required: true,
      localized: true,
    },
    {
      name: "description",
      type: "textarea",
      localized: true,
    },
    {
      name: "builtIn",
      type: "checkbox",
      defaultValue: false,
      access: {
        create: () => false,
        update: () => false,
      },
      admin: {
        readOnly: true,
        position: "sidebar",
      },
    },
    {
      type: "collapsible",
      label: "Capabilities",
      fields: [
        {
          name: "adminPanel",
          label: "Can open the backoffice",
          type: "checkbox",
          defaultValue: false,
        },
        {
          name: "contentWrite",
          label: "Can create, edit and delete content",
          type: "checkbox",
          defaultValue: false,
          admin: {
            description:
              "Content, notifications and forms. Custom entities use their own access rules.",
          },
        },
        {
          name: "apiKeySelfService",
          label: "Can manage their own API key",
          type: "checkbox",
          defaultValue: false,
        },
        {
          name: "auditRead",
          label: "Can read the audit log",
          type: "checkbox",
          defaultValue: false,
          admin: {
            description:
              "Read-only, in the backoffice and through the management API. Admins can always read it.",
          },
        },
        {
          name: "pipelines",
          label: "Can define pipelines",
          type: "checkbox",
          defaultValue: false,
          admin: {
            description:
              "Creates pipelines and changes, runs and deletes the ones it owns. Pipelines write with the access of the pipelines' API client, not of the user. Only has an effect where pipelines are turned on.",
          },
        },
      ],
    },
    {
      name: SECOND_STEP_ROLE_FIELD,
      label: "Needs a second step at login",
      type: "checkbox",
      defaultValue: false,
      admin: {
        description:
          "People with this role also enter a code from their phone or email. Who has none yet sets it up at the next login. For people with a password in Mzinga; an external provider has its own setting. Can be changed on built-in roles too.",
      },
    },
  ],
};

export default Roles;
