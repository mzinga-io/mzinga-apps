import { randomBytes } from "crypto";
import type { Response } from "express";
import type { Endpoint } from "mzinga/config";
import { ValidationError } from "mzinga/errors";
import {
  DEFAULT_PASSWORD_RULES,
  MAX_MIN_PASSWORD_LENGTH,
  MAX_PASSWORD_AGE_DAYS,
  MAX_PASSWORD_HISTORY,
  MIN_PASSWORD_LENGTH,
  PASSWORD_PARTS,
  PASSWORD_RULES_PATH,
  PasswordProblem,
  type PasswordPart,
  type PasswordRules,
} from "./PasswordModel";

/**
 * `PASSWORD_MIN_LENGTH`, `PASSWORD_REQUIRE` (a list, or `none`),
 * `PASSWORD_HISTORY` and `PASSWORD_MAX_AGE_DAYS`. A value that can't be read never makes the rules weaker
 * than the default.
 */
export const RulesFrom = (
  env: Record<string, string | undefined> = process.env,
): PasswordRules => {
  const length = String(env.PASSWORD_MIN_LENGTH ?? "").trim();
  const history = String(env.PASSWORD_HISTORY ?? "").trim();
  const maxAge = String(env.PASSWORD_MAX_AGE_DAYS ?? "").trim();
  const words = String(env.PASSWORD_REQUIRE ?? "")
    .toLowerCase()
    .split(",")
    .map((word) => word.trim())
    .filter(Boolean);
  const isNone = words.length === 1 && words[0] === "none";
  const isKnown =
    words.length > 0 &&
    words.every((word) => PASSWORD_PARTS.includes(word as PasswordPart));
  return {
    minLength: /^\d+$/.test(length)
      ? Math.min(
          Math.max(Number(length), MIN_PASSWORD_LENGTH),
          MAX_MIN_PASSWORD_LENGTH,
        )
      : DEFAULT_PASSWORD_RULES.minLength,
    require: isNone
      ? []
      : isKnown
        ? PASSWORD_PARTS.filter((part) => words.includes(part))
        : DEFAULT_PASSWORD_RULES.require,
    history: /^\d+$/.test(history)
      ? Math.min(Number(history), MAX_PASSWORD_HISTORY)
      : DEFAULT_PASSWORD_RULES.history,
    maxAgeDays: /^\d+$/.test(maxAge)
      ? Math.min(Number(maxAge), MAX_PASSWORD_AGE_DAYS)
      : DEFAULT_PASSWORD_RULES.maxAgeDays,
  };
};

/**
 * As core answers for a field, so that a page shows it there. The reason is in
 * the message too: the form of a user closes the box of the password.
 */
export const PasswordError = (message: string): ValidationError =>
  Object.assign(new ValidationError([{ field: "password", message }]), {
    message: `Password: ${message}`,
  });

/** For an account whose password nobody is told. Keeps every possible rule. */
export const RandomPassword = (): string =>
  `${randomBytes(48).toString("base64url")}aA1!`;

/**
 * `beforeValidate` of the users: whoever sets a password, and however. Not for
 * accounts that Mzinga makes by itself (`local`): the login with an external
 * provider gives them a random password that nobody uses.
 */
export const RefuseWeakPassword = ({ data, operation, req }: any) => {
  const password = data?.password;
  const isSet =
    operation === "create"
      ? password !== undefined && password !== null
      : Boolean(password);
  if (isSet && req?.payloadAPI !== "local") {
    const message = PasswordProblem(password, RulesFrom());
    if (message) {
      throw PasswordError(message);
    }
  }
  return data;
};

/** Without a login: whoever resets a password isn't logged in. */
export const PasswordRulesEndpoint: Endpoint = {
  path: PASSWORD_RULES_PATH,
  method: "get",
  handler: (_req: any, res: Response) => {
    res.json(RulesFrom());
  },
};
