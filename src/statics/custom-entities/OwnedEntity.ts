import { CollectionConfigWithExtends } from "../../types";
import {
  contentField,
  customAdmin,
  SafeFns,
  titleField,
} from "./shared";

/**
 * Field permissions, owner field: any logged-in user creates records; each
 * record's `owner` is set to its creator and only admins can change it.
 * Users read, update and delete their own records; staff see all of them.
 */
const OwnedEntity = {
  admin: { ...customAdmin, defaultColumns: ["title", "owner"] },
  safeAccess: {
    create: SafeFns.loggedIn,
    read: SafeFns.ownRecordsOrStaff,
    update: SafeFns.ownRecordsOrStaff,
    delete: SafeFns.ownRecordsOrStaff,
  },
  fields: [
    titleField,
    contentField,
    {
      name: "owner",
      type: "relationship",
      relationTo: "users",
      hasMany: false,
      safeAccess: {
        create: SafeFns.adminOnly,
        update: SafeFns.adminOnly,
      },
      // Values sent by non-admins are dropped by the field access above;
      // this sets the creator as owner.
      safeHooksBeforeChange: [
        "({ req, operation, value }) => operation === 'create' && !req.user?.roles?.includes('admin') ? req.user?.id : value",
      ],
      admin: { position: "sidebar", readOnly: true },
    },
  ],
} as CollectionConfigWithExtends;

export default OwnedEntity;
