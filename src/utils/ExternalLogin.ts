import { Slugs } from "../collections/Slugs";

/** How a person logged in: `_strategy` of `req.user`. Browser, then bearer token. */
export const EXTERNAL_LOGINS = [
  `${Slugs.Users}-oidc`,
  `${Slugs.Users}-oidc-bearer`,
];

/**
 * Whether this login came from an external provider. The account doesn't tell:
 * where passwords of Mzinga are on as well, the provider's people get a random
 * one that nobody knows.
 */
export const IsExternalLogin = (user: any): boolean =>
  EXTERNAL_LOGINS.includes(user?._strategy);
