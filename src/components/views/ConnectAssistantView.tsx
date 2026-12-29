import { Button } from "mzinga/components/elements";
import { MinimalTemplate } from "mzinga/components/templates";
import { useAuth, useConfig } from "mzinga/components/utilities";
import React, { useEffect, useState } from "react";
import { createUseStyles } from "react-jss";
import { Navigate, useLocation } from "react-router";
import {
  ASSISTANT_PATH,
  ASSISTANTS_SLUG,
  LEVEL_TEXTS,
  SIGN_IN_PATH,
} from "../../mcp/signin/SignInModel";
import type { SignInQuestion } from "../../mcp/signin/SignInModel";

const useStyles = createUseStyles({
  page: {
    maxWidth: "34rem",
    margin: "0 auto",
    "& h1": { fontSize: "1.8rem", lineHeight: 1.25 },
    "& code": { overflowWrap: "anywhere" },
  },
  levels: {
    margin: "1.5rem 0",
    padding: 0,
    border: 0,
    "& legend": { marginBottom: "0.75rem", fontWeight: 600 },
    "& label": {
      display: "flex",
      gap: "0.75rem",
      marginBottom: "0.5rem",
      padding: "0.9rem 1rem",
      border: "1px solid var(--theme-elevation-150)",
      cursor: "pointer",
    },
    "& strong, & small": { display: "block" },
    "& small": { fontSize: "0.95rem", color: "var(--theme-elevation-600)" },
  },
  note: {
    margin: "1rem 0",
    padding: "0.9rem 1rem",
    borderLeft: "4px solid var(--theme-warning-500)",
    background: "var(--theme-elevation-50)",
  },
  bad: { color: "var(--theme-error-600)", fontWeight: 600 },
  actions: { display: "flex", flexWrap: "wrap", gap: "0 1rem" },
});

const NO_ANSWER = "Mzinga doesn't answer. Reload the page to try again.";

const messageOf = async (response: Response): Promise<string> => {
  const body = await response.json().catch(() => null);
  return body?.errors?.[0]?.message || NO_ANSWER;
};

const Question: React.FC<{ id: string }> = ({ id }) => {
  const classes = useStyles();
  const { serverURL, routes } = useConfig();
  const [question, setQuestion] = useState<SignInQuestion | null>(null);
  const [level, setLevel] = useState("read");
  const [error, setError] = useState("");
  const [isBusy, setIsBusy] = useState(false);
  const [isDone, setIsDone] = useState(false);
  const address = `${serverURL}${routes.api}${SIGN_IN_PATH}/${encodeURIComponent(id)}`;

  useEffect(() => {
    let isCurrent = true;
    fetch(address, { credentials: "include" })
      .then(async (response) => {
        const message = response.ok ? "" : await messageOf(response);
        const its = response.ok ? await response.json() : null;
        if (isCurrent) {
          setError(message);
          setQuestion(its);
        }
      })
      .catch(() => {
        if (isCurrent) setError(NO_ANSWER);
      });
    return () => {
      isCurrent = false;
    };
  }, [address]);

  const answer = async (allow: boolean) => {
    setIsBusy(true);
    setError("");
    try {
      const response = await fetch(address, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ allow, level }),
      });
      if (response.ok) {
        const { redirectTo } = await response.json();
        setIsDone(true);
        window.location.assign(redirectTo);
        return;
      }
      setError(await messageOf(response));
    } catch {
      setError(NO_ANSWER);
    }
    setIsBusy(false);
  };

  if (isDone) {
    return (
      <div className={classes.page}>
        <h1>Done</h1>
        <p>Go back to your assistant. You can close this page.</p>
      </div>
    );
  }
  if (!question) {
    return (
      <div className={classes.page}>
        <h1>Connect an assistant</h1>
        {error ? <p role="alert">{error}</p> : <p>Loading…</p>}
      </div>
    );
  }
  return (
    <div className={classes.page}>
      <h1>May {question.name} work in Mzinga for you?</h1>
      <p>
        It comes from <strong>{question.site}</strong> and will work as{" "}
        <strong>{question.account}</strong>. It can never do more than you, and
        it doesn&apos;t see your password.
      </p>
      <p className={classes.note}>
        <strong>Did you just start this yourself, in your assistant?</strong> If
        not, or if somebody sent you this address, choose No.{" "}
        {question.onThisComputer
          ? "The answer goes to a program on this computer."
          : question.returnsTo !== question.site && (
              <>
                The answer goes to <strong>{question.returnsTo}</strong>.
              </>
            )}
      </p>
      <fieldset className={classes.levels}>
        <legend>What may it do?</legend>
        {LEVEL_TEXTS.filter(({ value }) => question.levels.includes(value)).map(
          ({ value, label, description }) => (
            <label key={value}>
              <input
                checked={level === value}
                name="level"
                onChange={() => setLevel(value)}
                type="radio"
                value={value}
              />
              <span>
                <strong>{label}</strong>
                <small>{description}</small>
              </span>
            </label>
          ),
        )}
      </fieldset>
      {error && (
        <p className={classes.bad} role="alert">
          {error}
        </p>
      )}
      <div className={classes.actions}>
        <Button disabled={isBusy} onClick={() => void answer(true)}>
          Yes, connect it
        </Button>
        <Button
          buttonStyle="secondary"
          disabled={isBusy}
          onClick={() => void answer(false)}
        >
          No
        </Button>
      </div>
      <p>
        You can disconnect it at any time under{" "}
        <a
          href={`${routes.admin}/collections/${ASSISTANTS_SLUG}`}
          rel="noreferrer"
          target="_blank"
        >
          Connected assistants
        </a>
        .
      </p>
    </div>
  );
};

/** Asks a person whether an assistant may work with their account (MCP10). */
const ConnectAssistantView: React.FC = () => {
  const { user } = useAuth();
  const { routes } = useConfig();
  const { pathname } = useLocation();
  const own = pathname.slice(routes.admin.length);
  // Nobody may show this page inside another one and catch the click.
  if (window.top !== window.self || user === undefined) {
    return null;
  }
  if (!user) {
    return (
      <Navigate
        replace
        to={`${routes.admin}/login?redirect=${encodeURIComponent(own)}`}
      />
    );
  }
  const id = own.slice(ASSISTANT_PATH.length + 1).split("/")[0];
  return (
    <MinimalTemplate>
      <Question id={id} key={id} />
    </MinimalTemplate>
  );
};

export default ConnectAssistantView;
