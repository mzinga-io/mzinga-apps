import { Field } from "mzinga/types";
import { Slugs } from "../collections/Slugs";
import { AccessUtils } from "../utils";

export const ByField = {
  Name: "by",
  Get(): Field {
    const accessUtils = new AccessUtils();
    return {
      name: ByField.Name,
      type: "relationship",
      relationTo: Slugs.Users,
      required: true,
      // `by` refers to a user: API clients must set it explicitly (admins only).
      defaultValue: ({ user }) =>
        user && user.collection !== Slugs.ApiClients ? user.id : undefined,
      // Only admins can choose the owner. For everyone else the value they
      // send is dropped and the default (the current user) applies, so a
      // record can't be attributed to someone else.
      access: {
        read: () => true,
        update: accessUtils.GetIsAdminFieldLevelAccess,
        create: accessUtils.GetIsAdminFieldLevelAccess,
      },
      admin: {
        position: "sidebar",
      },
    };
  },
};
