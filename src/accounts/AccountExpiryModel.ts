/**
 * Users whose access ends at a date. Also bundled in the admin UI: keep it free
 * of Node imports.
 */
export const ACCOUNT_EXPIRY_FIELD = "accountExpiresAt";

/** From that moment on. A date that can't be read counts as expired. */
export const IsExpired = (account: any, now = Date.now()): boolean => {
  const value = account?.[ACCOUNT_EXPIRY_FIELD];
  return Boolean(value) && !(new Date(value).getTime() > now);
};
