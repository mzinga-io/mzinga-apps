import { CollectionConfigWithExtends } from "../../types";
import {
  contentField,
  customAdmin,
  SafeFns,
  staffWrites,
  titleField,
} from "./shared";

/** Simple: logged-in users read; staff write; no versions. */
const SimpleEntity = {
  admin: customAdmin,
  safeAccess: {
    read: SafeFns.loggedIn,
  },
  accessByRoles: staffWrites,
  fields: [titleField, contentField],
} as CollectionConfigWithExtends;

export default SimpleEntity;
