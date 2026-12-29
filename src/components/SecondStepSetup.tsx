import { Button } from "mzinga/components/elements";
import { useConfig } from "mzinga/components/utilities";
import { QRCodeSVG } from "qrcode.react";
import React, { useState } from "react";
import { createUseStyles } from "react-jss";
import {
  SECOND_STEP_PATH,
  type SecondStepMethod,
} from "../secondStep/SecondStepModel";

export const useSecondStepStyles = createUseStyles({
  page: {
    maxWidth: "34rem",
    margin: "0 auto",
    "& h1": { fontSize: "1.8rem", lineHeight: 1.25 },
    "& ol": { margin: "1.25rem 0", paddingLeft: "1.25rem" },
    "& li": { marginBottom: "1rem" },
  },
  box: {
    margin: "1rem 0 1.25rem",
    "& label": { display: "block", fontWeight: 600, marginBottom: "0.3rem" },
    "& input": {
      width: "100%",
      padding: "0.7rem",
      fontSize: "1.1rem",
      fontFamily: "inherit",
      border: "1px solid var(--theme-elevation-250)",
      background: "var(--theme-input-bg)",
      color: "var(--theme-elevation-800)",
    },
  },
  // White around it, also in the dark theme: phones need it.
  picture: {
    display: "inline-block",
    margin: "0.75rem 0",
    padding: "0.75rem",
    background: "#fff",
    lineHeight: 0,
  },
  secret: { fontFamily: "monospace", overflowWrap: "anywhere" },
  codes: {
    display: "grid",
    gridTemplateColumns: "repeat(2, max-content)",
    gap: "0.4rem 2rem",
    margin: "1rem 0",
    padding: "1rem",
    listStyle: "none",
    fontFamily: "monospace",
    fontSize: "1.1rem",
    background: "var(--theme-elevation-50)",
  },
  choice: {
    display: "block",
    width: "100%",
    marginBottom: "0.75rem",
    padding: "1rem",
    textAlign: "left",
    font: "inherit",
    color: "inherit",
    background: "none",
    border: "1px solid var(--theme-elevation-150)",
    cursor: "pointer",
    "&:hover, &:focus-visible": {
      borderColor: "var(--theme-elevation-500)",
      background: "var(--theme-elevation-50)",
    },
    "& strong, & small": { display: "block" },
    "& small": { fontSize: "0.95rem", color: "var(--theme-elevation-600)" },
  },
  bad: { color: "var(--theme-error-600)", fontWeight: 600 },
  actions: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: "0 1.25rem",
  },
  link: {
    padding: 0,
    font: "inherit",
    color: "inherit",
    background: "none",
    border: 0,
    textDecoration: "underline",
    cursor: "pointer",
  },
});

export const NO_ANSWER = "Mzinga doesn't answer. Try again.";

/** Sends to Mzinga; the message of a refusal is meant for the person. */
export const useSend = () => {
  const { serverURL, routes } = useConfig();
  return async (
    path: string,
    body: object,
  ): Promise<{ ok: boolean; body: any; message: string }> => {
    try {
      const response = await fetch(`${serverURL}${routes.api}/users${path}`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const answer = await response.json().catch(() => null);
      return {
        ok: response.ok,
        body: answer,
        message: response.ok ? "" : answer?.errors?.[0]?.message || NO_ANSWER,
      };
    } catch {
      return { ok: false, body: null, message: NO_ANSWER };
    }
  };
};

export const CodeBox: React.FC<{
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
}> = ({ id, label, value, onChange }) => {
  const classes = useSecondStepStyles();
  return (
    <div className={classes.box}>
      <label htmlFor={id}>{label}</label>
      <input
        // The page is only about this box.
        autoFocus
        autoComplete="one-time-code"
        id={id}
        maxLength={20}
        onChange={(event) => onChange(event.target.value)}
        spellCheck={false}
        value={value}
      />
    </div>
  );
};

export const RecoveryCodes: React.FC<{
  codes: string[];
  onDone: () => void;
}> = ({ codes, onDone }) => {
  const classes = useSecondStepStyles();
  const [isCopied, setIsCopied] = useState(false);
  return (
    <div>
      <h1>Keep these recovery codes</h1>
      <p>
        If you lose your phone, each of these codes lets you in once. Print them
        or save them where you keep your passwords.{" "}
        <strong>Mzinga shows them only now.</strong>
      </p>
      <ul className={classes.codes}>
        {codes.map((code) => (
          <li key={code}>{code}</li>
        ))}
      </ul>
      <div className={classes.actions}>
        <Button onClick={onDone}>I saved them</Button>
        <Button
          buttonStyle="secondary"
          onClick={() =>
            void navigator.clipboard
              ?.writeText(codes.join("\n"))
              .then(() => setIsCopied(true))
          }
        >
          {isCopied ? "Copied" : "Copy"}
        </Button>
      </div>
    </div>
  );
};

type Started = {
  method: SecondStepMethod;
  setupTicket: string;
  secret?: string;
  address?: string;
  email?: string;
};

/**
 * Sets up the app or email: choose, prove it with a code, keep the recovery
 * codes. `proof` is the ticket of the login, or the password typed again.
 */
const SecondStepSetup: React.FC<{
  methods: SecondStepMethod[];
  proof: object;
  onDone: (secondStepTicket?: string) => void;
  onStartAgain: (message: string) => void;
}> = ({ methods, proof, onDone, onStartAgain }) => {
  const classes = useSecondStepStyles();
  const send = useSend();
  const [started, setStarted] = useState<Started | null>(null);
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const [isBusy, setIsBusy] = useState(false);
  const [finished, setFinished] = useState<{
    codes: string[];
    ticket?: string;
  } | null>(null);

  const start = async (method: SecondStepMethod) => {
    setIsBusy(true);
    const { ok, body, message } = await send(`${SECOND_STEP_PATH}/start`, {
      ...proof,
      method,
    });
    setIsBusy(false);
    if (ok) {
      setError("");
      setStarted({ method, ...body });
    } else {
      onStartAgain(message);
    }
  };
  const confirm = async (event: React.FormEvent) => {
    event.preventDefault();
    setIsBusy(true);
    const { ok, body, message } = await send(`${SECOND_STEP_PATH}/confirm`, {
      setupTicket: started.setupTicket,
      method: started.method,
      code,
    });
    setIsBusy(false);
    setError(message);
    if (!ok) {
      setCode("");
    } else if (body.recoveryCodes.length) {
      setFinished({ codes: body.recoveryCodes, ticket: body.secondStepTicket });
    } else {
      onDone(body.secondStepTicket);
    }
  };

  if (finished) {
    return (
      <RecoveryCodes
        codes={finished.codes}
        onDone={() => onDone(finished.ticket)}
      />
    );
  }
  if (!started) {
    return (
      <div>
        <h1>How do you want to get your codes?</h1>
        {methods.includes("app") && (
          <button
            className={classes.choice}
            disabled={isBusy}
            onClick={() => void start("app")}
            type="button"
          >
            <strong>With an app on my phone (recommended)</strong>
            <small>
              Google Authenticator, Microsoft Authenticator or another one.
              Works without a connection.
            </small>
          </button>
        )}
        {methods.includes("email") && (
          <button
            className={classes.choice}
            disabled={isBusy}
            onClick={() => void start("email")}
            type="button"
          >
            <strong>By email</strong>
            <small>
              Protects you less: who reads your mail can also reset your
              password.
            </small>
          </button>
        )}
      </div>
    );
  }
  return (
    <form onSubmit={(event) => void confirm(event)}>
      <h1>
        {started.method === "app" ? "Connect your app" : "Look at your mail"}
      </h1>
      {started.method === "app" ? (
        <ol>
          <li>
            Open the app on your phone. If you have none, install Google
            Authenticator or Microsoft Authenticator.
          </li>
          <li>
            In the app, tap <strong>+</strong> and choose to scan a QR code.
            Scan this one:
            <br />
            <span className={classes.picture}>
              <QRCodeSVG
                aria-label="QR code for the app"
                role="img"
                size={190}
                value={started.address}
              />
            </span>
            <br />
            Can&apos;t you scan it? Type this key in the app:{" "}
            <span className={classes.secret}>
              {started.secret.match(/.{1,4}/g).join(" ")}
            </span>
          </li>
          <li>The app now shows 6 digits. Type them here.</li>
        </ol>
      ) : (
        <p>
          We sent 6 digits to <strong>{started.email}</strong>. Type them here.
        </p>
      )}
      <CodeBox
        id="second-step-code"
        label="Code"
        onChange={setCode}
        value={code}
      />
      {error && (
        <p className={classes.bad} role="alert">
          {error}
        </p>
      )}
      <Button disabled={isBusy || !code.trim()} type="submit">
        Turn it on
      </Button>
    </form>
  );
};

export default SecondStepSetup;
