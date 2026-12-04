import { CollectionConfigWithExtends } from "../../types";
import { customAdmin, SafeFns, staffWrites, titleField } from "./shared";

const staffOnlyField = {
  read: SafeFns.staff,
  create: SafeFns.staff,
  update: SafeFns.staff,
};

/**
 * Field permissions, staff-only fields: a public catalogue entry. Anyone
 * reads title, description and price; `costPrice` and `internalNotes` are
 * returned to and writable by staff only.
 */
const StaffFieldsEntity = {
  admin: customAdmin,
  safeAccess: {
    read: SafeFns.anyone,
  },
  accessByRoles: staffWrites,
  fields: [
    titleField,
    { name: "description", type: "textarea", localized: true },
    { name: "price", type: "number", min: 0 },
    {
      name: "costPrice",
      type: "number",
      min: 0,
      safeAccess: staffOnlyField,
    },
    {
      name: "internalNotes",
      type: "textarea",
      safeAccess: staffOnlyField,
      admin: { description: "Visible to staff only, also on the API." },
    },
  ],
} as CollectionConfigWithExtends;

export default StaffFieldsEntity;
