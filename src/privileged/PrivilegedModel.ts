import type { SecondStepMethod } from "../secondStep/SecondStepModel";

/**
 * Privileged identity management: administrators need a second step, confirm
 * each administration action with a code, and all of them hear about it. Also
 * bundled in the admin UI: keep it free of Node imports.
 */
export const PRIVILEGED_SETTING = "PRIVILEGED_IDENTITY_MANAGEMENT_ENABLED";
/** Under `/api/users`: sends the code by email. */
export const PRIVILEGED_CODE_PATH = "/privileged-code";

/** `errors[0].data.privileged` of a refused administration action. */
export type PrivilegedQuestion = {
  /**
   * `code`: repeat the request with a code in the header of the second step.
   * `setup`: this person has no second step yet. `person`: API keys and
   * assistants can't confirm.
   */
  needs: "code" | "setup" | "person";
  methods: SecondStepMethod[];
  /** A code was sent to the email address. */
  sent?: boolean;
};

export const QuestionOf = (error: any): PrivilegedQuestion | undefined =>
  error?.data?.privileged;

/** For handlers with an error shape of their own: true when it was answered. */
export const SendQuestion = (res: any, error: any): boolean => {
  const privileged = QuestionOf(error);
  if (privileged) {
    res.status(error.status || 403).json({
      errors: [{ message: error.message, data: { privileged } }],
    });
  }
  return Boolean(privileged);
};
