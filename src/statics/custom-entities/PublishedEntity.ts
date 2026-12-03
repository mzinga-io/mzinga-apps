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
 * Advanced, versioning and published status: drafts and a Publish button.
 * Anonymous users and non-staff users see published records only; staff see
 * drafts too, including with `?draft=true` for previews.
 */
const PublishedEntity = {
  admin: customAdmin,
  versions: { drafts: true, maxPerDoc: 20 },
  safeAccess: {
    read: SafeFns.publishedOrStaff,
  },
  accessByRoles: {
    ...staffWrites,
    readVersions: STAFF_ROLES,
  },
  fields: [titleField, contentField],
} as CollectionConfigWithExtends;

export default PublishedEntity;
