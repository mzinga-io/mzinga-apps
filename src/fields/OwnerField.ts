import { Field } from "mzinga/types";
import { Slugs } from "../collections/Slugs";

export const OwnerField = {
  Name: "owner",
  Get(): Field {
    return {
      name: OwnerField.Name,
      type: "relationship",
      relationTo: Slugs.Users,
      hasMany: false,
      // Owners are people: API clients don't get one by default.
      defaultValue: ({ user }) =>
        user && user.collection !== Slugs.ApiClients ? user.id : undefined,
      admin: {
        position: "sidebar",
        readOnly: true,
        hidden: true,
      },
    };
  },
};
