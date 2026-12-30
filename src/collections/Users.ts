import type { CollectionConfig, Field } from "mzinga/types";

import { ConfigLoader } from "../configs/ConfigLoader";
import { AccessUtils, Roles } from "../utils";
import { CollectionUtils } from "../utils/CollectionUtils";
import { EnvUtils } from "../utils/EnvUtils";
import { RolesUtils } from "../utils/RolesUtils";
import { Media } from "./Media";
import { Slugs } from "./Slugs";
import { HelpField, HelpInList } from "../components/HelpLink";
import { RefuseExpiredLogin, KeepOwnExpiry } from "../accounts/AccountExpiry";
import { ACCOUNT_EXPIRY_FIELD } from "../accounts/AccountExpiryModel";
import {
  AskNewPassword,
  ForgetMustChange,
  ForgetMustChangeAfterReset,
  SaveNewPassword,
} from "../passwords/NewPassword";
import {
  ForgetPasswords,
  NotePassword,
  NotePasswordAfterReset,
  RefuseUsedPassword,
} from "../passwords/PasswordHistory";
import { MUST_CHANGE_PASSWORD_FIELD } from "../passwords/PasswordModel";
import {
  PasswordRulesEndpoint,
  RefuseWeakPassword,
} from "../passwords/PasswordRules";
import PasswordRulesField from "../components/fields/PasswordRulesField";
import SecondStepField from "../components/fields/SecondStepField";
import { SendPrivilegedCode } from "../privileged/PrivilegedAccess";
import { PRIVILEGED_CODE_PATH } from "../privileged/PrivilegedModel";
import SessionsField from "../components/fields/SessionsField";
import {
  EndSessionAtLogout,
  EndSessionsAfterNewPassword,
  EndSessionsAfterReset,
  ForgetSessions,
  NoteNewPassword,
  OpenSession,
  RenewSession,
  SessionEndpoints,
} from "../sessions/Sessions";
import {
  AskSecondStep,
  ForgetSecondStep,
  SecondStepEndpoints,
} from "../secondStep/SecondStep";
const Env = ConfigLoader?.LoadEnv() || {};
export const UserApiKeysEnabled = EnvUtils.GetAsBoolean(
  Env["PAYLOAD_PUBLIC_USER_API_KEYS_ENABLED"],
);

const access = new AccessUtils();

// API keys are credentials that bypass SSO and never expire: only admins
// can issue or change them, plus users with an `apiKeySelfService` role
// (Admin > Roles) for their own key. Merged with
// core's built-in API key fields. A key also works only while
// `enableAPIKey` is true (see APIKeyUtils.RequireEnabledAPIKey).
const UserApiKeyFields: Field[] = [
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
];
const collectionUtils = new CollectionUtils(Slugs.Users);
const HasOwnPasswords = !EnvUtils.GetAsBoolean(
  Env["PAYLOAD_PUBLIC_DISABLE_LOCAL_STRATEGY"],
);
// The browser has no use for the server's part.
const isServer = typeof window === "undefined";
const secondStep = HasOwnPasswords && isServer;
const Users: CollectionConfig = {
  slug: Slugs.Users,
  auth: {
    // API keys on users are off since Mzinga apps 2.0: applications use
    // api-clients. PAYLOAD_PUBLIC_USER_API_KEYS_ENABLED=true turns them back
    // on for one more major (public: the admin UI needs the same value).
    useAPIKey: UserApiKeysEnabled,
    ...(EnvUtils.GetAsBoolean(Env["PAYLOAD_PUBLIC_DISABLE_LOCAL_STRATEGY"])
      ? { disableLocalStrategy: true }
      : {}),
  },
  admin: {
    components: { BeforeListTable: [HelpInList("users")] },
    ...collectionUtils.GeneratePreviewConfig(),
    useAsTitle: "email",
    group: "Admin",
  },
  access: {
    ...access.GetIsAdminOrSelf(),
    // Only roles with `adminPanel` (Admin > Roles) can open the admin
    // panel. Without this, every logged-in user could, including users
    // auto-created by SSO.
    admin: access.GetCanAccessAdminPanel,
  },
  endpoints: isServer
    ? [
        {
          path: PRIVILEGED_CODE_PATH,
          method: "post",
          handler: SendPrivilegedCode,
        },
        ...SessionEndpoints,
        ...(secondStep ? [PasswordRulesEndpoint, ...SecondStepEndpoints] : []),
      ]
    : [],
  hooks: isServer
    ? {
        // The expiry first: nobody sets up a second step for a closed account.
        // The new password is checked before the code is asked for, which works
        // only once, and saved after it.
        beforeLogin: [
          RefuseExpiredLogin,
          ...(secondStep
            ? [AskNewPassword, AskSecondStep, SaveNewPassword]
            : []),
        ],
        ...(secondStep
          ? {
              beforeValidate: [
                RefuseWeakPassword,
                RefuseUsedPassword,
                NoteNewPassword,
              ],
              afterChange: [NotePassword, EndSessionsAfterNewPassword],
              afterAuthEvent: [
                ForgetMustChangeAfterReset,
                NotePasswordAfterReset,
                EndSessionsAfterReset,
              ],
            }
          : {}),
        afterLogin: [OpenSession],
        afterRefresh: [RenewSession],
        afterLogout: [EndSessionAtLogout],
        afterDelete: [
          ForgetSessions,
          ...(secondStep ? [ForgetSecondStep, ForgetPasswords] : []),
        ],
      }
    : {},
  fields: [
    HelpField("users"),
    ...(HasOwnPasswords
      ? [
          {
            name: "passwordRules",
            type: "ui",
            admin: { components: { Field: PasswordRulesField } },
          } as Field,
          {
            name: MUST_CHANGE_PASSWORD_FIELD,
            label: "Must change the password at the next login",
            type: "checkbox",
            defaultValue: false,
            access: {
              create: access.GetIsAdminFieldLevelAccess,
              update: access.GetIsAdminFieldLevelAccess,
            },
            hooks: isServer ? { beforeChange: [ForgetMustChange] } : {},
            admin: {
              description:
                "For a password that you choose for somebody else: it works for one login, which asks for a new one. Mzinga then clears this by itself. The new password also ends the open sessions of this person.",
            },
          } as Field,
          {
            name: "secondStep",
            type: "ui",
            admin: { components: { Field: SecondStepField } },
          } as Field,
        ]
      : []),
    {
      name: "sessions",
      type: "ui",
      admin: { components: { Field: SessionsField } },
    },
    // Only with user API keys on: without useAPIKey, core adds no key
    // fields and these would become plain fields.
    ...(UserApiKeysEnabled ? UserApiKeyFields : []),
    {
      name: "email",
      type: "email",
      admin: {
        readOnly: true,
      },
    },
    {
      name: ACCOUNT_EXPIRY_FIELD,
      label: "Account expires",
      type: "date",
      access: {
        create: access.GetIsAdminFieldLevelAccess,
        update: access.GetIsAdminFieldLevelAccess,
      },
      hooks: isServer ? { beforeChange: [KeepOwnExpiry] } : {},
      admin: {
        position: "sidebar",
        date: { pickerAppearance: "dayAndTime" },
        description:
          "From then on, this person can't use Mzinga: no login, no API key, no open session. Nothing is deleted. A later date, or none, lets them in again with the same password and key.",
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
  accountExpiresAt?: string;
  mustChangePassword?: boolean;
  createdAt: string;
  updatedAt: string;
}
