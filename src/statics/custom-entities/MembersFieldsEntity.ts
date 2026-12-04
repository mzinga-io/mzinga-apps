import { CollectionConfigWithExtends } from "../../types";
import { customAdmin, SafeFns, staffWrites, titleField } from "./shared";

/**
 * Field permissions, members-only fields: public events. Anyone reads the
 * title, date and description; `meetingLink` is returned to logged-in users
 * only.
 */
const MembersFieldsEntity = {
  admin: { ...customAdmin, defaultColumns: ["title", "startsAt"] },
  safeAccess: {
    read: SafeFns.anyone,
  },
  accessByRoles: staffWrites,
  fields: [
    titleField,
    { name: "startsAt", type: "date", required: true },
    { name: "description", type: "textarea", localized: true },
    {
      name: "meetingLink",
      type: "text",
      safeAccess: {
        read: SafeFns.loggedIn,
      },
      admin: { description: "Returned to logged-in users only." },
    },
  ],
} as CollectionConfigWithExtends;

export default MembersFieldsEntity;
