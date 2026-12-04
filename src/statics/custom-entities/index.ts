import { CollectionConfigWithExtends } from "../../types";
import AdvancedEntity from "./AdvancedEntity";
import ExtensionEntity from "./ExtensionEntity";
import MembersFieldsEntity from "./MembersFieldsEntity";
import OwnedEntity from "./OwnedEntity";
import PublishedEntity from "./PublishedEntity";
import SimpleEntity from "./SimpleEntity";
import SimplePublicEntity from "./SimplePublicEntity";
import StaffFieldsEntity from "./StaffFieldsEntity";
import VersionedEntity from "./VersionedEntity";

export type CustomEntityTemplate = {
  /** Stored as `jsonDefinition.kind`. Don't rename existing values. */
  value: string;
  label: string;
  description: string;
  definition: CollectionConfigWithExtends;
  /** Extends an existing collection instead of creating a new one. */
  isExtension?: boolean;
};

/**
 * Templates offered by the custom entities JSON editor. "Staff" means the
 * `admin` and `editor` roles. Every template sets each operation it needs, so
 * it behaves the same whatever CUSTOM_ENTITIES_DEFAULT_ACCESS is.
 */
export const CustomEntityTemplates: CustomEntityTemplate[] = [
  {
    value: "SimpleEntity",
    label: "Simple",
    description:
      "Logged-in users read. Staff create and update; admins delete. No versions.",
    definition: SimpleEntity,
  },
  {
    value: "SimplePublicEntity",
    label: "Simple Public",
    description:
      "Anyone reads, anonymous users included. Staff create and update; admins delete.",
    definition: SimplePublicEntity,
  },
  {
    value: "VersionedEntity",
    label: "Advanced: versioning",
    description:
      "Logged-in users read. Every save keeps a version that staff can view and restore. No draft or published status.",
    definition: VersionedEntity,
  },
  {
    value: "PublishedEntity",
    label: "Advanced: versioning and published status",
    description:
      "Drafts and publishing. Everyone, anonymous users included, sees published records only; staff also see drafts and history.",
    definition: PublishedEntity,
  },
  {
    value: "AdvancedEntity",
    label: "Advanced: versioning, published status and private flag",
    description:
      "Like the previous one, plus a private flag: anonymous users see published, non-private records; logged-in users see all published records; staff see everything.",
    definition: AdvancedEntity,
  },
  {
    value: "StaffFieldsEntity",
    label: "Field permissions: staff-only fields",
    description:
      "Public records with some fields (cost price, internal notes) returned to and writable by staff only.",
    definition: StaffFieldsEntity,
  },
  {
    value: "MembersFieldsEntity",
    label: "Field permissions: members-only fields",
    description:
      "Public records with a field (meeting link) returned to logged-in users only.",
    definition: MembersFieldsEntity,
  },
  {
    value: "OwnedEntity",
    label: "Field permissions: owner field",
    description:
      "Logged-in users create records and see only their own; the owner is set automatically and only admins can change it. Staff see all records.",
    definition: OwnedEntity,
  },
  {
    value: "ExtensionEntity",
    label: "Extension entity",
    description:
      "Adds fields and access rules to an existing collection.",
    definition: ExtensionEntity,
    isExtension: true,
  },
];

export const GetCustomEntityTemplate = (
  value: string | undefined,
): CustomEntityTemplate | undefined =>
  CustomEntityTemplates.find(
    (t) => t.value.toLowerCase() === (value || "").toLowerCase(),
  );

export {
  AdvancedEntity,
  ExtensionEntity,
  MembersFieldsEntity,
  OwnedEntity,
  PublishedEntity,
  SimpleEntity,
  SimplePublicEntity,
  StaffFieldsEntity,
  VersionedEntity,
};
