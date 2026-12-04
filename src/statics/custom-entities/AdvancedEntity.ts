import { CollectionConfigWithExtends } from "../../types";
import {
  contentField,
  customAdmin,
  isPrivateField,
  SafeFns,
  STAFF_ROLES,
  staffWrites,
  titleField,
} from "./shared";

/**
 * Advanced, versioning, published status and private flag:
 * - anonymous users see published records that aren't private;
 * - logged-in users see all published records;
 * - staff see everything, drafts included.
 */
const AdvancedEntity = {
  admin: { ...customAdmin, defaultColumns: ["title", "isPrivate", "_status"] },
  versions: { drafts: true, maxPerDoc: 20 },
  safeAccess: {
    read: SafeFns.publishedPublicOrStaff,
  },
  accessByRoles: {
    ...staffWrites,
    readVersions: STAFF_ROLES,
  },
  fields: [titleField, contentField, isPrivateField],
} as CollectionConfigWithExtends;

export default AdvancedEntity;
