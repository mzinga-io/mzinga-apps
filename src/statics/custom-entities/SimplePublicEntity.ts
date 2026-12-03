import { CollectionConfigWithExtends } from "../../types";
import {
  contentField,
  customAdmin,
  SafeFns,
  staffWrites,
  titleField,
} from "./shared";

/** Simple Public: anyone reads, anonymous users included; staff write. */
const SimplePublicEntity = {
  admin: customAdmin,
  safeAccess: {
    read: SafeFns.anyone,
  },
  accessByRoles: staffWrites,
  fields: [titleField, contentField],
} as CollectionConfigWithExtends;

export default SimplePublicEntity;
