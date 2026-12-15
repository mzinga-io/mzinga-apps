import type { CollectionConfig } from "mzinga/types";
import { AccessUtils } from "../../utils";
import { Slugs } from "../Slugs";

const access = new AccessUtils();
const AdminOperations: CollectionConfig = {
  slug: Slugs.AdminOperations,
  // Replaced by the audit log (decision AO1): read-only, its records are
  // copied into `audit-log` at startup, removed in 2.0.
  access: {
    ...access.GetIsAdminOnly(),
    create: () => false,
    update: () => false,
    delete: () => false,
  },
  admin: {
    description: "Replaced by the Audit log. Kept read-only until Mzinga 2.0.",
    useAsTitle: "operation",
    defaultColumns: ["operation", "user"],
    group: "Admin",
  },
  fields: [
    {
      name: "operation",
      type: "text",
      defaultValue: () => "test",
      admin: {
        readOnly: true,
      },
      required: true,
    },
    {
      name: "user",
      type: "relationship",
      relationTo: [Slugs.Users],
      admin: {
        readOnly: true,
      },
    },
    {
      name: "additionalData",
      type: "json",
      admin: {
        readOnly: true,
      },
    },
  ],
};
export default AdminOperations;
