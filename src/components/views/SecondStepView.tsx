import { Button, Gutter } from "mzinga/components/elements";
import { DefaultTemplate } from "mzinga/components/templates";
import { useAuth, useConfig } from "mzinga/components/utilities";
import React, { useCallback, useEffect, useState } from "react";
import { Navigate } from "react-router";
import {
  SECOND_STEP_PATH,
  type SecondStepState,
} from "../../secondStep/SecondStepModel";
import SecondStepSetup, {
  NO_ANSWER,
  RecoveryCodes,
  useSecondStepStyles,
  useSend,
} from "../SecondStepSetup";

type Task = "setup" | "codes" | "off";
const TASKS: Record<Task, string> = {
  setup: "Set it up",
  codes: "New recovery codes",
  off: "Turn it off",
};

const Page: React.FC = () => {
  const classes = useSecondStepStyles();
  const { serverURL, routes } = useConfig();
  const send = useSend();
  const [state, setState] = useState<SecondStepState | null>(null);
  const [task, setTask] = useState<Task | null>(null);
  const [password, setPassword] = useState("");
  const [currentCode, setCurrentCode] = useState("");
  const [isProven, setIsProven] = useState(false);
  const [codes, setCodes] = useState<string[] | null>(null);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  const load = useCallback(() => {
    fetch(`${serverURL}${routes.api}/users${SECOND_STEP_PATH}`, {
      credentials: "include",
    })
      .then(async (response) => {
        if (!response.ok) throw new Error();
        setState(await response.json());
      })
      .catch(() => setError(NO_ANSWER));
  }, [routes.api, serverURL]);
  useEffect(load, [load]);

  const finish = (text: string) => {
    setTask(null);
    setIsProven(false);
    setPassword("");
    setCurrentCode("");
    setCodes(null);
    setError("");
    setMessage(text);
    load();
  };
  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (task === "setup") {
      setError("");
      setIsProven(true);
      return;
    }
    const {
      ok,
      body,
      message: refusal,
    } = await send(
      `${SECOND_STEP_PATH}/${task === "off" ? "off" : "recovery-codes"}`,
      { password, currentCode },
    );
    setCurrentCode("");
    if (!ok) {
      setError(refusal);
    } else if (task === "off") {
      finish("The second step is off.");
    } else {
      setCodes(body.recoveryCodes);
    }
  };

  if (!state) {
    return error ? <p role="alert">{error}</p> : <p>Loading…</p>;
  }
  if (!state.ownPassword) {
    return (
      <p>You log in with an external provider: set up the second step there.</p>
    );
  }
  if (codes) {
    return (
      <RecoveryCodes
        codes={codes}
        onDone={() => finish("The new recovery codes are ready.")}
      />
    );
  }
  if (task === "setup" && isProven) {
    return (
      <SecondStepSetup
        methods={state.available}
        onDone={() => finish("The second step is on.")}
        onStartAgain={(refusal) => {
          setIsProven(false);
          setCurrentCode("");
          setError(refusal);
        }}
        proof={{ password, currentCode }}
      />
    );
  }
  const isOn = state.methods.length > 0;
  if (task) {
    return (
      <form onSubmit={(event) => void submit(event)}>
        <h1>{TASKS[task]}</h1>
        <div className={classes.box}>
          <label htmlFor="second-step-password">Your password</label>
          <input
            autoComplete="current-password"
            autoFocus
            id="second-step-password"
            onChange={(event) => setPassword(event.target.value)}
            type="password"
            value={password}
          />
        </div>
        {isOn && (
          <div className={classes.box}>
            <label htmlFor="second-step-current">
              {state.methods.includes("email")
                ? "A code, or a recovery code. Leave it empty to get one by email"
                : "A code from your app, or a recovery code"}
            </label>
            <input
              autoComplete="one-time-code"
              id="second-step-current"
              onChange={(event) => setCurrentCode(event.target.value)}
              value={currentCode}
            />
          </div>
        )}
        {error && (
          <p className={classes.bad} role="alert">
            {error}
          </p>
        )}
        <div className={classes.actions}>
          <Button
            disabled={
              !password ||
              (isOn && !currentCode && !state.methods.includes("email"))
            }
            type="submit"
          >
            Continue
          </Button>
          <button
            className={classes.link}
            onClick={() => finish("")}
            type="button"
          >
            Cancel
          </button>
        </div>
      </form>
    );
  }
  return (
    <div>
      <h1>Second step at login: {isOn ? "on" : "off"}</h1>
      {message && <p role="status">{message}</p>}
      <p>
        {isOn
          ? `After your password you enter a code ${state.methods
              .map((m) => (m === "app" ? "from your app" : "from your mail"))
              .join(
                " or ",
              )}. ${state.recoveryCodesLeft} recovery codes are left.`
          : "Somebody who learns your password can log in as you. With a second step they also need your phone."}
      </p>
      {state.required && <p>One of your roles needs the second step.</p>}
      <div className={classes.actions}>
        <Button onClick={() => setTask("setup")}>
          {isOn ? "Change the app or add a way" : "Set it up"}
        </Button>
        {isOn && (
          <Button buttonStyle="secondary" onClick={() => setTask("codes")}>
            New recovery codes
          </Button>
        )}
        {isOn && !state.required && (
          <Button buttonStyle="secondary" onClick={() => setTask("off")}>
            Turn it off
          </Button>
        )}
      </div>
    </div>
  );
};

/** The person's own second step at login (MFA1). */
const SecondStepView: React.FC = () => {
  const { user } = useAuth();
  const { routes } = useConfig();
  const classes = useSecondStepStyles();
  if (user === undefined) {
    return null;
  }
  if (!user) {
    return (
      <Navigate
        replace
        to={`${routes.admin}/login?redirect=${encodeURIComponent(SECOND_STEP_PATH)}`}
      />
    );
  }
  return (
    <DefaultTemplate>
      <Gutter>
        <div className={classes.page}>
          <Page />
        </div>
      </Gutter>
    </DefaultTemplate>
  );
};

export default SecondStepView;
