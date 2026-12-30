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
export type PasswordRules = {
  minLength: number;
  require: PasswordPart[];
  /** The last passwords that can't be used again; 0: all can. */
  history: number;
  /** After these days the login asks for a new one; 0: never. */
  maxAgeDays: number;
};

export const DEFAULT_PASSWORD_RULES: PasswordRules = {
  minLength: 12,
  require: ["uppercase", "lowercase", "number"],
  history: 12,
  // Regular changes lead to weaker passwords: only for who has to.
  maxAgeDays: 0,
};
export const MIN_PASSWORD_LENGTH = 8;
export const MAX_MIN_PASSWORD_LENGTH = 64;
export const MAX_PASSWORD_HISTORY = 24;
export const MAX_PASSWORD_AGE_DAYS = 3650;

/** `errors[0].data.newPassword` of a login that needs a new password. */
export type NewPasswordQuestion = {
  rules: PasswordRules;
  /** An administrator chose the one they have, or it is too old. */
  reason: "temporary" | "expired";
};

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

const describeHistory = (history: number): string =>
  history > 1
    ? ` Not one of the last ${history} passwords.`
    : history === 1
      ? " Not the password of today."
      : "";

/** "At least 12 characters, with an uppercase letter and a number." */
export const DescribeRules = ({
  history,
  maxAgeDays,
  minLength,
  require,
}: PasswordRules): string =>
  `At least ${minLength} characters${
    require.length
      ? `, with ${list(require.map((part) => PARTS[part].name))}`
      : ""
  }.${describeHistory(history)}${
    maxAgeDays > 0
      ? ` You choose a new one after ${maxAgeDays} ${maxAgeDays === 1 ? "day" : "days"}.`
      : ""
  }`;

/**
 * What is missing; null when the password is fine. Short: the forms cut longer
 * messages off. Only the server knows the passwords from before.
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
