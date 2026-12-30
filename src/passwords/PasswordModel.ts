/**
 * What a password must have, and the new password that an administrator can ask
 * for. Also bundled in the admin UI: keep it free of Node imports.
 */
export const PASSWORD_RULES_PATH = "/password-rules";
export const MUST_CHANGE_PASSWORD_FIELD = "mustChangePassword";

export const PASSWORD_PARTS = [
  "uppercase",
  "lowercase",
  "number",
  "symbol",
] as const;
export type PasswordPart = (typeof PASSWORD_PARTS)[number];
export type PasswordRules = { minLength: number; require: PasswordPart[] };

export const DEFAULT_PASSWORD_RULES: PasswordRules = {
  minLength: 12,
  require: ["uppercase", "lowercase", "number"],
};
export const MIN_PASSWORD_LENGTH = 8;
export const MAX_MIN_PASSWORD_LENGTH = 64;

/** `errors[0].data.newPassword` of a login that needs a new password. */
export type NewPasswordQuestion = { rules: PasswordRules };

const PARTS: Record<
  PasswordPart,
  { name: string; short: string; pattern: RegExp }
> = {
  uppercase: { name: "an uppercase letter", short: "A-Z", pattern: /\p{Lu}/u },
  lowercase: { name: "a lowercase letter", short: "a-z", pattern: /\p{Ll}/u },
  number: { name: "a number", short: "0-9", pattern: /\p{N}/u },
  symbol: {
    name: "a symbol, such as ! or -",
    short: "a symbol",
    pattern: /[^\p{L}\p{N}\s]/u,
  },
};

const list = (names: string[]): string =>
  names.length > 1
    ? `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`
    : names.join("");

/** "At least 12 characters, with an uppercase letter and a number." */
export const DescribeRules = ({ minLength, require }: PasswordRules): string =>
  `At least ${minLength} characters${
    require.length
      ? `, with ${list(require.map((part) => PARTS[part].name))}`
      : ""
  }.`;

/**
 * What is missing; null when the password is fine. Short: the forms cut longer
 * messages off.
 */
export const PasswordProblem = (
  password: unknown,
  rules: PasswordRules,
): string | null => {
  if (typeof password !== "string") {
    return "The password must be text.";
  }
  const missing = rules.require
    .filter((part) => !PARTS[part].pattern.test(password))
    .map((part) => PARTS[part].short);
  // Characters as a person counts them, not UTF-16 units.
  if (Array.from(password).length < rules.minLength) {
    missing.unshift(`${rules.minLength}+ characters`);
  }
  return missing.length ? `Still needs ${missing.join(", ")}.` : null;
};
