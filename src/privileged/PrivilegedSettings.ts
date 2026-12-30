import { EnvUtils } from "../utils/EnvUtils";
import { PRIVILEGED_SETTING } from "./PrivilegedModel";

export const ADMIN_ROLE = "admin";

/** Off unless the installation turns it on (`privilegedIdentityManagement`). */
export const IsPrivilegedOn = (
  env: Record<string, string | undefined> = process.env,
): boolean => EnvUtils.GetAsBoolean(env[PRIVILEGED_SETTING]);

export const IsAdmin = (user: any): boolean =>
  Array.isArray(user?.roles) &&
  user.roles.some((role: any) => String(role?.id ?? role) === ADMIN_ROLE);
