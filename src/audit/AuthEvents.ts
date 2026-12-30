import { MZingaLogger } from "../utils/MZingaLogger";
import { RecordAudit } from "./AuditLog";

/** Names of the account actions in the audit log. */
export const AuditActions = {
  Login: "login",
  LoginFailed: "login-failed",
  LoginFailedSkipped: "login-failed-skipped",
  Logout: "logout",
  PasswordChanged: "password-changed",
  PasswordResetRequested: "password-reset-requested",
  PasswordReset: "password-reset",
  AccountUnlocked: "account-unlocked",
  SecondStepOn: "second-step-on",
  SecondStepOff: "second-step-off",
  SecondStepReset: "second-step-reset",
  RecoveryCodeUsed: "recovery-code-used",
  SessionEnded: "session-ended",
  AllSessionsEnded: "all-sessions-ended",
  ConfirmationFailed: "confirmation-failed",
} as const;

const ACTIONS: Record<string, string> = {
  login: AuditActions.Login,
  loginFailed: AuditActions.LoginFailed,
  logout: AuditActions.Logout,
  passwordResetRequested: AuditActions.PasswordResetRequested,
  passwordReset: AuditActions.PasswordReset,
  accountUnlocked: AuditActions.AccountUnlocked,
};

/** The account itself did it: whoever has the password or the link. */
const BY_THE_ACCOUNT = new Set(["login", "logout", "passwordReset"]);

export const MAX_FAILED_LOGINS = 60;
const WINDOW_MS = 60_000;

/**
 * Lets `max` failed logins a minute through, for each instance: anyone can
 * cause them, and they must not fill the database. The number left out is
 * reported once, when the minute is over.
 */
export class FailedLoginLimit {
  private count = 0;
  private skipped = 0;
  private timer?: NodeJS.Timeout;

  constructor(
    private readonly onSkipped: (skipped: number) => void,
    private readonly max = MAX_FAILED_LOGINS,
    private readonly windowMs = WINDOW_MS,
  ) {}

  Allow(): boolean {
    if (!this.timer) {
      this.timer = setTimeout(() => this.close(), this.windowMs);
      this.timer.unref?.();
    }
    if (this.count < this.max) {
      this.count++;
      return true;
    }
    this.skipped++;
    return false;
  }

  private close() {
    const { skipped } = this;
    this.count = 0;
    this.skipped = 0;
    this.timer = undefined;
    if (skipped) {
      this.onSkipped(skipped);
    }
  }
}

/**
 * Core's `afterAuthEvent` hook. The text typed as email of an unknown account
 * isn't recorded: people type passwords into the wrong field.
 */
export const CreateAfterAuthEvent = (max?: number, windowMs?: number) => {
  let payload: any;
  let slug: string | undefined;
  const limit = new FailedLoginLimit(
    (skipped) => {
      RecordAudit(payload, {
        action: AuditActions.LoginFailedSkipped,
        collection: slug,
        outcome: "failure",
        administration: false,
        summary: `${skipped} more failed login(s) in the same minute`,
        details: { skipped },
      }).catch((error) =>
        MZingaLogger.Instance?.error(
          `[AUDIT] Could not record skipped logins: ${error?.message}`,
        ),
      );
    },
    max,
    windowMs,
  );
  return async (args: any): Promise<void> => {
    const { collection, context, event, method, reason, req, user } = args;
    const action = ACTIONS[event];
    if (!action) {
      return;
    }
    const failed = event === "loginFailed";
    if (failed) {
      payload = req.payload;
      slug = collection.slug;
      if (!limit.Allow()) {
        return;
      }
    }
    await RecordAudit(
      req.payload,
      {
        action,
        collection: collection.slug,
        documentId: user?.id,
        outcome: failed ? "failure" : "success",
        // Unlocking is done by an administrator for someone else.
        administration: event === "accountUnlocked",
        ...(failed && !user ? { summary: "Unknown account" } : {}),
        details: { method, ...(reason ? { reason } : {}) },
      },
      {
        req,
        context,
        // Who failed to log in is not known, only which account was tried.
        ...(BY_THE_ACCOUNT.has(event)
          ? { user }
          : { user: failed ? null : req.user || null }),
      },
    );
  };
};
