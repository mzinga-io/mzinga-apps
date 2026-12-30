import { Button } from "mzinga/components/elements";
import { useConfig } from "mzinga/components/utilities";
import React, { useEffect, useRef, useState } from "react";
import { createUseStyles } from "react-jss";
import {
  PRIVILEGED_CODE_PATH,
  type PrivilegedQuestion,
  QuestionOf,
} from "../privileged/PrivilegedModel";
import {
  SECOND_STEP_HEADER,
  SECOND_STEP_PATH,
} from "../secondStep/SecondStepModel";
import { CodeBox, useSecondStepStyles, useSend } from "./SecondStepSetup";

const useStyles = createUseStyles({
  dialog: {
    width: "min(30rem, calc(100vw - 2rem))",
    padding: "1.5rem",
    border: "1px solid var(--theme-elevation-150)",
    background: "var(--theme-bg)",
    color: "var(--theme-text)",
    "&::backdrop": { background: "rgba(0, 0, 0, 0.5)" },
    "& h2": { fontSize: "1.5rem", lineHeight: 1.25, margin: "0 0 0.75rem" },
  },
});

type Asked = {
  question: PrivilegedQuestion;
  message: string;
  isAgain: boolean;
  /** The code, or nothing when the person gives up. */
  answer: (code: string | null) => void;
};

const readQuestion = async (response: Response) => {
  if (response.status !== 403) {
    return null;
  }
  const body = await response
    .clone()
    .json()
    .catch(() => null);
  const error = body?.errors?.[0];
  const question = QuestionOf(error);
  return question ? { question, message: String(error.message) } : null;
};

/**
 * With privileged identity management, Mzinga refuses an administration action
 * until it comes with a code. Every page and form of the backoffice calls the
 * API with `fetch`: here the refusal becomes a question, and the same call is
 * made again with the answer.
 */
const ConfirmPrivileged: React.FC<{ children?: React.ReactNode }> = ({
  children,
}) => {
  const classes = useStyles();
  const shared = useSecondStepStyles();
  const { serverURL, routes } = useConfig();
  const send = useSend();
  const dialog = useRef<HTMLDialogElement>(null);
  const [asked, setAsked] = useState<Asked | null>(null);
  const [code, setCode] = useState("");
  const [note, setNote] = useState("");

  useEffect(() => {
    const plain = window.fetch;
    const own = `${serverURL || window.location.origin}${routes.api}`;
    // One question at a time, also when a page makes several calls at once.
    let last: Promise<unknown> = Promise.resolve();
    const ask = (question: Omit<Asked, "answer">): Promise<string | null> => {
      const next = last.then(
        () =>
          new Promise<string | null>((answer) => {
            setCode("");
            setNote("");
            setAsked({ ...question, answer });
          }),
      );
      last = next;
      return next;
    };
    const confirming: typeof fetch = async (input, init) => {
      let response = await plain(input, init);
      // Core and Mzinga's pages call with an address, never with a Request.
      if (input instanceof Request || !String(input).startsWith(own)) {
        return response;
      }
      let asking = await readQuestion(response);
      for (let isAgain = false; asking; isAgain = true) {
        const given = await ask({ ...asking, isAgain });
        if (given === null) {
          return response;
        }
        const headers = new Headers(init?.headers);
        headers.set(SECOND_STEP_HEADER, given);
        response = await plain(input, { ...init, headers });
        asking = await readQuestion(response);
      }
      return response;
    };
    window.fetch = confirming;
    return () => {
      if (window.fetch === confirming) {
        window.fetch = plain;
      }
    };
  }, [routes.api, serverURL]);

  useEffect(() => {
    if (asked && !dialog.current?.open) {
      dialog.current?.showModal();
    }
  }, [asked]);

  const close = (answer: string | null) => {
    dialog.current?.close();
    setAsked(null);
    asked?.answer(answer);
  };
  const { needs, methods = [], sent } = asked?.question || {};
  const hasApp = methods.includes("app");

  return (
    <>
      {children}
      <dialog
        aria-labelledby="confirm-privileged"
        className={classes.dialog}
        onCancel={(event) => {
          event.preventDefault();
          close(null);
        }}
        ref={dialog}
      >
        {asked && needs === "code" && (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              // The form behind the dialog must not hear it.
              event.stopPropagation();
              close(code.trim());
            }}
          >
            <h2 id="confirm-privileged">Confirm with a code</h2>
            <p>
              This change needs an administrator. All administrators get a
              message about it.
            </p>
            <p role="status">
              {note ||
                (hasApp
                  ? "Type the 6 digits that the app on your phone shows for Mzinga now. Each code works once: after a change, wait for the next one."
                  : sent || !asked.isAgain
                    ? "Type the 6 digits that we sent to your email."
                    : "")}
            </p>
            <CodeBox
              id="privileged-code"
              label="Code"
              onChange={setCode}
              value={code}
            />
            {asked.isAgain && (
              <p className={shared.bad} role="alert">
                {asked.message}
              </p>
            )}
            <div className={shared.actions}>
              <Button disabled={!code.trim()} type="submit">
                Confirm
              </Button>
              <button
                className={shared.link}
                onClick={() => close(null)}
                type="button"
              >
                Cancel
              </button>
              {methods.includes("email") && (
                <button
                  className={shared.link}
                  onClick={() =>
                    void send(PRIVILEGED_CODE_PATH, {}).then(
                      ({ ok, message }) =>
                        setNote(
                          ok
                            ? "We sent a code to your email. It is good for 10 minutes."
                            : message,
                        ),
                    )
                  }
                  type="button"
                >
                  {hasApp ? "Send me a code by email" : "Send a new code"}
                </button>
              )}
            </div>
          </form>
        )}
        {asked && needs !== "code" && (
          <div>
            <h2 id="confirm-privileged">Not possible yet</h2>
            <p>{asked.message}</p>
            <div className={shared.actions}>
              {needs === "setup" && (
                <Button
                  el="anchor"
                  newTab
                  url={`${routes.admin}${SECOND_STEP_PATH}`}
                >
                  Set it up
                </Button>
              )}
              <button
                className={shared.link}
                onClick={() => close(null)}
                type="button"
              >
                Close
              </button>
            </div>
          </div>
        )}
      </dialog>
    </>
  );
};

export default ConfirmPrivileged;
