import { Button } from "mzinga/components/elements";
import { LogoGraphic } from "mzinga/components/graphics";
import { MinimalTemplate } from "mzinga/components/templates";
import { Meta, useAuth, useConfig } from "mzinga/components/utilities";
import React, { useState } from "react";
import { useTranslation } from "react-i18next";
import { Link, useLocation, useNavigate } from "react-router";
import type { SecondStepQuestion } from "../../secondStep/SecondStepModel";
import {
  DescribeRules,
  type NewPasswordQuestion,
  PasswordProblem,
} from "../../passwords/PasswordModel";
import SecondStepSetup, {
  CodeBox,
  useSecondStepStyles,
  useSend,
} from "../SecondStepSetup";

type Credentials = { email: string; password: string; newPassword?: string };

const SENT = "We sent a code to your email. It is good for 10 minutes.";

/**
 * Core's login page with a second step (MFA1). The password stays in this
 * page until the login is complete: Mzinga keeps no half login.
 */
const LoginView: React.FC = () => {
  const { t } = useTranslation("authentication");
  const classes = useSecondStepStyles();
  const navigate = useNavigate();
  const { search } = useLocation();
  const { user, fetchFullUser } = useAuth() as any;
  const {
    admin: {
      autoLogin,
      components: { afterLogin = [], beforeLogin = [], graphics } = {},
      logoutRoute,
      user: userSlug,
    },
    collections,
    routes: { admin },
  } = useConfig();
  const send = useSend();
  const Logo = graphics?.Logo || LogoGraphic;
  const prefill = autoLogin && autoLogin.prefillOnly ? autoLogin : null;
  const hasPasswords = !collections.find(({ slug }) => slug === userSlug)?.auth
    ?.disableLocalStrategy;

  const [credentials, setCredentials] = useState<Credentials | null>(null);
  const [question, setQuestion] = useState<SecondStepQuestion | null>(null);
  const [change, setChange] = useState<NewPasswordQuestion | null>(null);
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [isBusy, setIsBusy] = useState(false);

  const logIn = async (who: Credentials, extra: object = {}) => {
    setIsBusy(true);
    setError("");
    setNote("");
    const { ok, body, message } = await send("/login", { ...who, ...extra });
    setIsBusy(false);
    setCode("");
    if (ok) {
      await fetchFullUser();
      // Always inside the backoffice, whatever the address says.
      navigate(admin + (new URLSearchParams(search).get("redirect") || ""));
      return;
    }
    const data = body?.errors?.[0]?.data;
    if (data?.newPassword) {
      setCredentials(who);
      if (who.newPassword) setError(message);
      setChange(data.newPassword);
      return;
    }
    const next: SecondStepQuestion | undefined = data?.secondStep;
    if (!next) {
      setError(message);
      return;
    }
    setChange(null);
    setCredentials(who);
    if ("secondStepCode" in extra) setError(message);
    if (next.sent) setNote(SENT);
    setQuestion(next);
  };
  const startAgain = (message = "") => {
    setCredentials(null);
    setQuestion(null);
    setChange(null);
    setCode("");
    setNote("");
    setError(message);
  };

  const submitPassword = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    // From the form itself: password managers don't always tell React.
    const form = new FormData(event.currentTarget);
    void logIn({
      email: String(form.get("email")),
      password: String(form.get("password")),
    });
  };

  const submitNewPassword = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const newPassword = String(form.get("new-password"));
    const problem =
      newPassword !== String(form.get("repeat-password"))
        ? "The two passwords aren't the same."
        : newPassword === credentials.password
          ? "Choose another password than the one you have."
          : PasswordProblem(newPassword, change.rules);
    if (problem) {
      setError(problem);
      return;
    }
    void logIn({ ...credentials, newPassword });
  };

  const alert = error && (
    <p className={classes.bad} role="alert">
      {error}
    </p>
  );

  let content: React.ReactNode;
  if (user) {
    content = (
      <div className="login__wrap">
        <h1>{t("alreadyLoggedIn")}</h1>
        <p>
          <Link to={`${admin}${logoutRoute}`}>{t("logOut")}</Link>
        </p>
        <Button buttonStyle="secondary" el="link" to={admin}>
          {t("general:backToDashboard")}
        </Button>
      </div>
    );
  } else if (change) {
    content = (
      <form className={classes.page} onSubmit={submitNewPassword}>
        <h1>Choose a new password</h1>
        <p>
          {change.reason === "expired"
            ? "The one you have is too old. Choose one that you use only here."
            : "The one you have is only for one login. Choose one that nobody else knows."}
        </p>
        <p id="new-password-rules">{DescribeRules(change.rules)}</p>
        {/* For password managers: which account the new password is for. */}
        <input
          autoComplete="username"
          hidden
          name="username"
          readOnly
          value={credentials.email}
        />
        <div className={classes.box}>
          <label htmlFor="field-new-password">New password</label>
          <input
            aria-describedby="new-password-rules"
            autoComplete="new-password"
            // The page is only about this box.
            autoFocus
            id="field-new-password"
            name="new-password"
            required
            type="password"
          />
        </div>
        <div className={classes.box}>
          <label htmlFor="field-repeat-password">The same again</label>
          <input
            autoComplete="new-password"
            id="field-repeat-password"
            name="repeat-password"
            required
            type="password"
          />
        </div>
        {alert}
        <div className={classes.actions}>
          <Button disabled={isBusy} type="submit">
            Save and log in
          </Button>
          <button
            className={classes.link}
            onClick={() => startAgain()}
            type="button"
          >
            Log in with another account
          </button>
        </div>
      </form>
    );
  } else if (question?.needs === "setup") {
    content = (
      <div className={classes.page}>
        <p>
          Your account needs a second step at login: after the password, a code
          that only you get.
        </p>
        <SecondStepSetup
          methods={question.methods}
          onDone={(secondStepTicket) =>
            void logIn(credentials, { secondStepTicket })
          }
          onStartAgain={startAgain}
          proof={{ setupTicket: question.setupTicket }}
        />
        {alert}
      </div>
    );
  } else if (question) {
    const hasApp = question.methods.includes("app");
    const hasEmail = question.methods.includes("email");
    content = (
      <form
        className={classes.page}
        onSubmit={(event) => {
          event.preventDefault();
          void logIn(credentials, { secondStepCode: code });
        }}
      >
        <h1>Enter your code</h1>
        <p role="status">
          {note ||
            (hasApp
              ? "Open the app on your phone and type the 6 digits that it shows for Mzinga."
              : "Type the 6 digits that we sent to your email.")}
        </p>
        <CodeBox
          id="field-second-step"
          label="Code"
          onChange={setCode}
          value={code}
        />
        {alert}
        <Button disabled={isBusy || !code.trim()} type="submit">
          {t("login")}
        </Button>
        {hasEmail && (
          <p>
            <button
              className={classes.link}
              disabled={isBusy}
              onClick={() => void logIn(credentials, { secondStepMail: true })}
              type="button"
            >
              {hasApp ? "Send me a code by email" : "Send a new code"}
            </button>
          </p>
        )}
        <p>
          No phone at hand? Type one of your recovery codes. Lost those too? An
          administrator can turn off your second step.
        </p>
        <button
          className={classes.link}
          onClick={() => startAgain()}
          type="button"
        >
          Log in with another account
        </button>
      </form>
    );
  } else {
    content = (
      <>
        <div className="login__brand">
          <Logo />
        </div>
        {beforeLogin.map((Component, index) => (
          <Component key={index} />
        ))}
        {hasPasswords && (
          <form className="login__form" onSubmit={submitPassword}>
            <div className="login__inputWrap">
              <div className="field-type email">
                <label className="field-label" htmlFor="field-email">
                  {t("general:email")}
                  <span className="required">*</span>
                </label>
                <input
                  autoComplete="email"
                  defaultValue={prefill?.email}
                  id="field-email"
                  name="email"
                  required
                  type="email"
                />
              </div>
              <div className="field-type password">
                <label className="field-label" htmlFor="field-password">
                  {t("general:password")}
                  <span className="required">*</span>
                </label>
                <input
                  autoComplete="current-password"
                  defaultValue={prefill?.password}
                  id="field-password"
                  name="password"
                  required
                  type="password"
                />
              </div>
            </div>
            {alert}
            <Link to={`${admin}/forgot`}>{t("forgotPasswordQuestion")}</Link>
            <div className="form-submit">
              <Button disabled={isBusy} type="submit">
                {t("login")}
              </Button>
            </div>
          </form>
        )}
        {afterLogin.map((Component, index) => (
          <Component key={index} />
        ))}
      </>
    );
  }

  return (
    <MinimalTemplate className="login">
      <Meta
        description={t("loginUser")}
        keywords={t("login")}
        title={t("login")}
      />
      {content}
    </MinimalTemplate>
  );
};

export default LoginView;
