import type { CollectionConfig } from "mzinga/types";
import { Forbidden } from "mzinga/errors";
import { AUDIT_LOG_SLUG, AUDIT_WRITE_CONTEXT } from "../../audit/AuditLog";
import AuditLogFilters from "../../components/AuditLogFilters";
import AuditActorCell from "../../components/fields/AuditActorCell";
import { AccessUtils, Roles } from "../../utils/AccessUtils";
import { HelpField, HelpInList } from "../../components/HelpLink";

const canRead = ({ req }) =>
  Boolean(
    req?.user?.roles?.some((role: unknown) => {
      const id =
        typeof role === "string" ? role : (role as { id?: string })?.id;
      return id === Roles.Admin || AccessUtils.GetAuditReadRoles().includes(id);
    }),
  );

const readOnly = { readOnly: true };

/**
 * Append-only audit log (decision AO1). No API caller can create, update or
 * delete entries, admins included: access is closed and the hooks refuse any
 * write that doesn't come from Mzinga's own audit writer. Old entries expire
 * after AUDIT_LOG_RETENTION_DAYS (default 365; 0 keeps them).
 */
const AuditLog: CollectionConfig = {
  slug: AUDIT_LOG_SLUG,
  labels: { singular: "Audit entry", plural: "Audit log" },
  access: {
    read: canRead,
    create: () => false,
    update: () => false,
    delete: () => false,
  },
  admin: {
    group: "Admin",
    components: { BeforeListTable: [HelpInList("audit-log"), AuditLogFilters] },
    useAsTitle: "action",
    defaultColumns: [
      "createdAt",
      "action",
      "collectionSlug",
      "documentId",
      "actor",
      "outcome",
    ],
    description:
      "Changes to every collection, logins and operations, recorded by Mzinga. Entries can't be changed or deleted.",
  },
  timestamps: true,
  hooks: {
    beforeChange: [
      ({ operation, context }) => {
        if (operation !== "create" || !context?.[AUDIT_WRITE_CONTEXT]) {
          throw new Forbidden();
        }
      },
    ],
    beforeDelete: [
      () => {
        throw new Forbidden();
      },
    ],
  },
  fields: [
    HelpField("audit-log"),
    {
      name: "action",
      type: "text",
      required: true,
      index: true,
      admin: readOnly,
    },
    // Not "collection": Mongoose reserves that path name on documents.
    {
      name: "collectionSlug",
      label: "Collection",
      type: "text",
      index: true,
      admin: readOnly,
    },
    { name: "documentId", type: "text", index: true, admin: readOnly },
    {
      name: "administration",
      type: "checkbox",
      index: true,
      admin: readOnly,
    },
    {
      name: "outcome",
      type: "select",
      defaultValue: "success",
      options: ["success", "failure"],
      admin: readOnly,
    },
    {
      name: "actor",
      type: "group",
      admin: { ...readOnly, components: { Cell: AuditActorCell } },
      fields: [
        {
          name: "type",
          type: "select",
          options: ["user", "api-client", "api-key", "system", "anonymous"],
          admin: readOnly,
        },
        { name: "id", type: "text", index: true, admin: readOnly },
        { name: "label", type: "text", admin: readOnly },
      ],
    },
    { name: "origin", type: "text", admin: readOnly },
    { name: "correlationId", type: "text", index: true, admin: readOnly },
    { name: "summary", type: "text", admin: readOnly },
    { name: "changes", type: "json", admin: readOnly },
    { name: "details", type: "json", admin: readOnly },
    // TTL index (expireAfterSeconds 0), created at startup.
    {
      name: "expiresAt",
      type: "date",
      admin: { ...readOnly, position: "sidebar" },
    },
    // admin-operations record this entry was copied from.
    { name: "legacyId", type: "text", index: true, admin: { hidden: true } },
  ],
};

export default AuditLog;
