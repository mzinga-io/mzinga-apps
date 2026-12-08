import type { CollectionConfig } from "mzinga/types";

import { ConfigLoader } from "../configs/ConfigLoader";
import { AccessUtils, Roles } from "../utils";
import { CollectionUtils } from "../utils/CollectionUtils";
import { EnvUtils } from "../utils/EnvUtils";
import { RolesUtils } from "../utils/RolesUtils";
import { Media } from "./Media";
import { Slugs } from "./Slugs";
const Env = ConfigLoader?.LoadEnv() || {};

const access = new AccessUtils();
const collectionUtils = new CollectionUtils(Slugs.Users);
const Users: CollectionConfig = {
  slug: Slugs.Users,
  auth: {
    // useAPIKey will add a generated token visible to the user in the admin UI that can then be used to make API requests
    useAPIKey: true,
    ...(EnvUtils.GetAsBoolean(Env["PAYLOAD_PUBLIC_DISABLE_LOCAL_STRATEGY"])
      ? { disableLocalStrategy: true }
      : {}),
  },
  admin: {
    ...collectionUtils.GeneratePreviewConfig(),
    useAsTitle: "email",
    group: "Admin",
  },
  access: {
    ...access.GetIsAdminOrSelf(),
    // Only staff roles (PAYLOAD_PUBLIC_ADMIN_PANEL_ROLES) can open the admin
    // panel. Without this, every logged-in user could, including users
    // auto-created by SSO.
    admin: access.GetCanAccessAdminPanel,
  },
  fields: [
    // API keys are credentials that bypass SSO and never expire: only admins
    // can issue or change them, plus users with a role listed in
    // PAYLOAD_PUBLIC_API_KEY_SELF_SERVICE_ROLES for their own key. Merged with
    // core's built-in API key fields. A key also works only while
    // `enableAPIKey` is true (see APIKeyUtils.RequireEnabledAPIKey).
    {
      name: "enableAPIKey",
      type: "checkbox",
      access: {
        create: access.GetCanManageAPIKeyFieldLevelAccess,
        update: access.GetCanManageAPIKeyFieldLevelAccess,
      },
    },
    {
      name: "apiKey",
      type: "text",
      access: {
        create: access.GetCanManageAPIKeyFieldLevelAccess,
        update: access.GetCanManageAPIKeyFieldLevelAccess,
      },
    },
    // Core computes the key's lookup hash from the raw request data, before
    // the access check above drops `apiKey`, and authenticates on that hash.
    // Restrict it the same way, or a user could still set their own key.
    {
      name: "apiKeyIndex",
      type: "text",
      access: {
        create: access.GetCanManageAPIKeyFieldLevelAccess,
        update: access.GetCanManageAPIKeyFieldLevelAccess,
      },
    },
    {
      name: "email",
      type: "email",
      admin: {
        readOnly: true,
      },
    },
    {
      type: "row",
      fields: [
        {
          name: "firstName",
          type: "text",
          required: true,
          admin: {
            width: "50%",
          },
        },
        {
          name: "lastName",
          type: "text",
          required: true,
          admin: {
            width: "50%",
          },
        },
      ],
    },
    {
      name: "twitter",
      type: "text",
    },
    {
      name: "photo",
      type: "upload",
      relationTo: "media",
      admin: {
        description: "Changes will reflect at next login operation",
      },
    },
    {
      name: "photo_url",
      type: "text",
      saveToJWT: true,
      hidden: true,
      hooks: {
        beforeChange: [
          async ({ data, req }) => {
            if (!data.photo) {
              return;
            }
            const media = await req.payload.findByID({
              collection: Slugs.Media,
              id: data.photo,
            });
            if (!media) {
              return;
            }
            const _sizes = media.sizes as any;
            if (_sizes?.profile) {
              return _sizes.profile.url;
            }
            if (_sizes?.thumbnail) {
              return _sizes.thumbnail.url;
            }
            return media.url;
          },
        ],
      },
    },
    {
      // Relationship to the `roles` collection, whose IDs are the role names:
      // stored values stay plain strings (`["admin"]`). maxDepth 0 keeps them
      // unpopulated everywhere (JWT, req.user, API responses), so access
      // checks keep comparing strings.
      name: "roles",
      type: "relationship",
      relationTo: Slugs.Roles,
      hasMany: true,
      maxDepth: 0,
      defaultValue: () => [Roles.Public],
      required: true,
      saveToJWT: true,
      access: {
        ...access.GetIsAdminOrSelfFieldLevel(),
      },
      hooks: {
        beforeValidate: [RolesUtils.FilterKnownRoles],
      },
    },
  ],
};

export default Users;

export interface User {
  id: string;
  firstName: string;
  lastName: string;
  twitter?: string;
  photo?: string | Media;
  roles: string[];
  email?: string;
  resetPasswordToken?: string;
  resetPasswordExpiration?: string;
  loginAttempts?: number;
  lockUntil?: string;
  createdAt: string;
  updatedAt: string;
}
