/**
 * The second step at login for Mzinga's own users (decisions MFA1, MFA2). Also
 * bundled in the admin UI: keep it free of Node imports.
 */
export const SECOND_STEP_PATH = "/second-step";
export const SECOND_STEP_ROLE_FIELD = "secondStepRequired";
/** For GraphQL, which has no field for the code. */
export const SECOND_STEP_HEADER = "x-mzinga-second-step";

export type SecondStepMethod = "app" | "email";

/** `errors[0].data.secondStep` of a login that needs more than the password. */
export type SecondStepQuestion = {
  /** `code`: send one. `setup`: a role needs it, and it isn't set up yet. */
  needs: "code" | "setup";
  methods: SecondStepMethod[];
  /** A code was sent to the email address. */
  sent?: boolean;
  /** Allows the setup, for a quarter of an hour. */
  setupTicket?: string;
};

export type SecondStepState = {
  /** False: this person logs in with an external provider. */
  ownPassword: boolean;
  methods: SecondStepMethod[];
  available: SecondStepMethod[];
  required: boolean;
  recoveryCodesLeft: number;
};
