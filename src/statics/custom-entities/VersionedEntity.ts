import { CollectionConfigWithExtends } from "../../types";
import {
  contentField,
  customAdmin,
  SafeFns,
  STAFF_ROLES,
  staffWrites,
  titleField,
} from "./shared";

/**
 * Advanced, versioning only: every save keeps a version; staff can view and
 * restore history. No draft or published status: what's saved is what
 * readers see.
 */
const VersionedEntity = {
  admin: customAdmin,
  versions: { maxPerDoc: 20 },
  safeAccess: {
    read: SafeFns.loggedIn,
  },
  accessByRoles: {
    ...staffWrites,
    readVersions: STAFF_ROLES,
  },
  fields: [titleField, contentField],
} as CollectionConfigWithExtends;

export default VersionedEntity;
