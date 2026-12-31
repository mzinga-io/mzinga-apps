import { Button, Gutter } from "mzinga/components/elements";
import { useStepNav } from "mzinga/components/hooks";
import { DefaultTemplate } from "mzinga/components/templates";
import { useAuth, useConfig } from "mzinga/components/utilities";
import React, { useEffect, useMemo, useState } from "react";
import { createUseStyles } from "react-jss";
import { Link, Navigate, useLocation, useNavigate } from "react-router";
import RichText from "../RichText";
import { PIPELINE_CREDENTIALS_SLUG } from "../../pipelines/CredentialModel";
import { ValidateCredentialName } from "../../pipelines/PipelineModel";
import { ManualSystemOf } from "../../pipelines/setup/ManualSystems";
import {
  CONNECT_PATH,
  ReadAnswersOf,
  SETUP_GUIDES,
  SetupGuideOf,
} from "../../pipelines/setup/SetupGuides";
import type {
  Answers,
  SetupBox,
  SetupGuide,
} from "../../pipelines/setup/SetupGuides";

const useStyles = createUseStyles({
  page: { maxWidth: "46rem", paddingBottom: "4rem" },
  cards: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fill, minmax(17rem, 1fr))",
    gap: "1rem",
    margin: "1.5rem 0",
    padding: 0,
    listStyle: "none",
    "& a": {
      display: "block",
      height: "100%",
      padding: "1.25rem",
      border: "1px solid var(--theme-elevation-150)",
      textDecoration: "none",
      "&:hover, &:focus-visible": {
        borderColor: "var(--theme-elevation-500)",
        background: "var(--theme-elevation-50)",
      },
    },
    "& strong": {
      display: "block",
      marginBottom: "0.4rem",
      fontSize: "1.1rem",
    },
  },
  steps: {
    listStyle: "none",
    margin: "1.5rem 0",
    padding: 0,
    "& > li": {
      display: "flex",
      gap: "1rem",
      padding: "1.25rem 0",
      borderTop: "1px solid var(--theme-elevation-100)",
    },
  },
  number: {
    flex: "0 0 2rem",
    height: "2rem",
    borderRadius: "50%",
    lineHeight: "2rem",
    textAlign: "center",
    fontWeight: 700,
    background: "var(--theme-elevation-100)",
  },
  step: {
    flex: 1,
    minWidth: 0,
    "& > p": { margin: "0.25rem 0 0.75rem", fontSize: "1.05rem" },
    "& code": {
      padding: "0.05rem 0.3rem",
      background: "var(--theme-elevation-100)",
      overflowWrap: "anywhere",
    },
  },
  link: {
    display: "inline-block",
    margin: "0 0 0.5rem",
    padding: "0.5rem 1rem",
    border: "1px solid var(--theme-elevation-800)",
    textDecoration: "none",
    fontWeight: 600,
  },
  box: {
    margin: "0.75rem 0 1rem",
    "& label": { display: "block", fontWeight: 600, marginBottom: "0.3rem" },
    "& input, & select": {
      width: "100%",
      padding: "0.7rem",
      fontSize: "1rem",
      fontFamily: "inherit",
      border: "1px solid var(--theme-elevation-250)",
      background: "var(--theme-input-bg)",
      color: "var(--theme-elevation-800)",
    },
    "& p": { margin: "0.35rem 0 0" },
  },
  help: { color: "var(--theme-elevation-600)" },
  good: { color: "var(--theme-success-750)" },
  bad: { color: "var(--theme-error-600)", fontWeight: 600 },
  result: {
    margin: "1.5rem 0",
    padding: "1.25rem",
    border: "2px solid currentColor",
    "& p": { margin: "0 0 0.75rem", color: "var(--theme-text)" },
    "& p:last-child": { marginBottom: 0 },
  },
  actions: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: "0 1.25rem",
  },
  admin: {
    margin: "1.5rem 0",
    "& summary": { cursor: "pointer", fontWeight: 600 },
    "& textarea": {
      width: "100%",
      margin: "0.75rem 0",
      padding: "0.75rem",
      font: "inherit",
      border: "1px solid var(--theme-elevation-250)",
      background: "var(--theme-input-bg)",
      color: "var(--theme-elevation-800)",
    },
  },
});

type Problems = Record<string, string>;
type Outcome =
  | { state: "idle" | "working" }
  | { state: "done"; message: string; id: string; name: string }
  | { state: "failed"; message: string; canSkip: boolean };

const BoxView: React.FC<{
  box: SetupBox;
  value: string;
  problem?: string;
  classes: Record<string, string>;
  onChange: (value: string) => void;
  onLeave: () => void;
}> = ({ box, value, problem, classes, onChange, onLeave }) => {
  const id = `connect-${box.name}`;
  const isGood =
    Boolean(value.trim()) && !box.choices && "value" in box.read(value.trim());
  const common = {
    id,
    value,
    onBlur: onLeave,
    "aria-describedby": `${id}-about`,
    "aria-invalid": Boolean(problem),
  };
  return (
    <div className={classes.box}>
      <label htmlFor={id}>
        {box.label}
        {box.optional ? " (you can leave this empty)" : ""}
      </label>
      {box.choices ? (
        <select {...common} onChange={(e) => onChange(e.target.value)}>
          <option value="">Choose…</option>
          {box.choices.map((choice) => (
            <option key={choice.value} value={choice.value}>
              {choice.label}
            </option>
          ))}
        </select>
      ) : (
        <input
          {...common}
          // Browsers would offer the user's own password with another value.
          autoComplete={box.secret ? "new-password" : "off"}
          onChange={(e) => onChange(e.target.value)}
          placeholder={box.secret ? "Paste it here" : box.example}
          spellCheck={false}
          type={box.secret ? "password" : "text"}
        />
      )}
      <div id={`${id}-about`}>
        {problem ? (
          <p className={classes.bad} role="alert">
            <RichText text={problem} />
          </p>
        ) : isGood ? (
          <p className={classes.good}>✓ Looks right</p>
        ) : null}
        {box.help && (
          <p className={classes.help}>
            <RichText text={box.help} />
          </p>
        )}
      </div>
    </div>
  );
};

/** Only for a new one: pipelines refer to the name, so it never changes. */
const nameBox = ({ credentialName }: SetupGuide): SetupBox => ({
  name: "name",
  label: "What do you want to call this connection?",
  help: `Pipelines use this name, and it can't be changed later. With more than one account or project, give each its own, such as \`${credentialName}-sales\` and \`${credentialName}-support\`. If you leave it empty, it is called \`${credentialName}\`, with a number behind it when that name is taken.`,
  example: credentialName,
  optional: true,
  read: (value) =>
    ValidateCredentialName(value, true) === true
      ? { value }
      : {
          problem: `Use only lower-case letters, digits and dashes, at most 63, such as \`${credentialName}-sales\`.`,
        },
});

const GuideView: React.FC<{
  guide: SetupGuide;
  id?: string;
  savedName?: string;
  saved?: Answers;
  classes: Record<string, string>;
}> = ({ guide, id, savedName, saved, classes }) => {
  const { routes, serverURL } = useConfig();
  const [values, setValues] = useState<Answers>(saved || {});
  const [name, setName] = useState("");
  const [problems, setProblems] = useState<Problems>({});
  const [outcome, setOutcome] = useState<Outcome>({ state: "idle" });
  const [copied, setCopied] = useState(false);
  // What is right already, also with something too much around it.
  const { answers } = useMemo(
    () => ReadAnswersOf(guide, values),
    [guide, values],
  );
  const isWorking = outcome.state === "working";
  const credentials = `${routes.admin}/collections/${PIPELINE_CREDENTIALS_SLUG}`;

  const show = (found: Problems) => {
    setProblems(found);
    const first = ["name", ...guide.boxes.map((box) => box.name)].find(
      (box) => found[box],
    );
    if (first) {
      document.getElementById(`connect-${first}`)?.focus();
    }
  };
  const leave = (box: SetupBox) => {
    const text = (values[box.name] ?? "").trim();
    const read = text ? box.read(text) : undefined;
    setProblems((before) => ({
      ...before,
      [box.name]: read && "problem" in read ? read.problem : "",
    }));
    if (read && "value" in read && !box.secret) {
      setValues((before) => ({ ...before, [box.name]: read.value }));
    }
  };
  const naming = nameBox(guide);
  const nameProblems = (): Problems => {
    const text = name.trim();
    const read = !id && text ? naming.read(text) : undefined;
    return read && "problem" in read ? { name: read.problem } : {};
  };
  const send = async (withoutTest = false) => {
    const read = ReadAnswersOf(guide, values, { complete: true });
    const found = {
      ...nameProblems(),
      ...Object.fromEntries(read.problems.map((p) => [p.box, p.message])),
    };
    if (Object.keys(found).length) {
      setOutcome({ state: "idle" });
      return show(found);
    }
    setProblems({});
    setOutcome({ state: "working" });
    try {
      const response = await fetch(
        `${serverURL}${routes.api}/${PIPELINE_CREDENTIALS_SLUG}/connect`,
        {
          method: "POST",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            guide: guide.id,
            ...(id ? { id } : { name: name.trim() }),
            answers: values,
            withoutTest,
          }),
        },
      );
      const body = await response.json().catch(() => ({}));
      if (response.ok) {
        // The secret isn't needed here any more.
        setValues(answersToKeep(guide, answers));
        return setOutcome({ state: "done", ...body });
      }
      const errors: { message: string; path?: string }[] = body.errors || [];
      show(
        Object.fromEntries(
          errors.filter((e) => e.path).map((e) => [e.path, e.message]),
        ),
      );
      return setOutcome({
        state: "failed",
        message:
          errors.map((e) => e.message).join(" ") ||
          "Something went wrong. Try again.",
        canSkip: response.status === 422,
      });
    } catch {
      return setOutcome({
        state: "failed",
        message: "Mzinga doesn't answer. Check your connection and try again.",
        canSkip: false,
      });
    }
  };

  if (outcome.state === "done") {
    return (
      <>
        <div className={`${classes.result} ${classes.good}`} role="status">
          <h2>✓ Done</h2>
          <p>
            <RichText text={outcome.message} />
          </p>
          <p>
            In a pipeline, it has the name <code>{outcome.name}</code>. It can
            be used in about a minute.
          </p>
        </div>
        <p>
          Did an assistant send you here? Go back to it and say that you are
          done. You don&apos;t have to tell it the token or key.
        </p>
        <div className={classes.actions}>
          <Button el="link" to={`${routes.admin}/collections/pipelines`}>
            Go to the pipelines
          </Button>
          <Link to={`${routes.admin}${CONNECT_PATH}`}>
            Connect another system
          </Link>
        </div>
      </>
    );
  }
  const page = `${window.location.origin}${routes.admin}${CONNECT_PATH}/${id || `new/${guide.id}`}`;
  const text = guide.adminText?.(answers, page);
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void send();
      }}
    >
      <p>{guide.purpose}</p>
      {guide.isUntried && (
        <p className={classes.help}>
          We made these steps from the documentation of the provider, and
          haven&apos;t tried them with a real account yet. If something looks
          different there, please tell us.
        </p>
      )}
      {!id && (
        <p>
          {ManualSystemOf(guide.manualSystem)?.isOwnServer
            ? "On your own server, or do you know the settings already?"
            : "Do you know the settings already?"}{" "}
          <Link to={`${credentials}/create?system=${guide.manualSystem}`}>
            Set it up manually
          </Link>
        </p>
      )}
      {text && (
        <details className={classes.admin}>
          <summary>
            You are not the administrator? Here is a text to send to them
          </summary>
          <textarea
            aria-label="Text for the administrator"
            readOnly
            rows={16}
            value={text}
          />
          <Button
            buttonStyle="secondary"
            onClick={() =>
              void navigator.clipboard
                ?.writeText(text)
                .then(() => setCopied(true))
            }
            size="small"
            type="button"
          >
            {copied ? "Copied" : "Copy the text"}
          </Button>
        </details>
      )}
      {id ? (
        savedName && (
          <p>
            In a pipeline, it has the name <code>{savedName}</code>.
          </p>
        )
      ) : (
        <BoxView
          box={naming}
          classes={classes}
          onChange={setName}
          onLeave={() => {
            setName((before) => before.trim());
            setProblems((before) => ({
              ...before,
              name: nameProblems().name ?? "",
            }));
          }}
          problem={problems.name}
          value={name}
        />
      )}
      <ol className={classes.steps}>
        {guide.steps(answers).map((step, index) => (
          <li key={index}>
            <span aria-hidden className={classes.number}>
              {index + 1}
            </span>
            <div className={classes.step}>
              <p>
                <RichText text={step.text} />
              </p>
              {step.link && (
                <a
                  className={classes.link}
                  href={step.link.url}
                  rel="noopener noreferrer"
                  target="_blank"
                >
                  {step.link.label} ↗
                </a>
              )}
              {guide.boxes
                .filter(({ name }) => step.boxes?.includes(name))
                .map((box) => (
                  <BoxView
                    box={box}
                    classes={classes}
                    key={box.name}
                    onChange={(value) =>
                      setValues((before) => ({ ...before, [box.name]: value }))
                    }
                    onLeave={() => leave(box)}
                    problem={problems[box.name]}
                    value={values[box.name] ?? ""}
                  />
                ))}
            </div>
          </li>
        ))}
      </ol>
      {outcome.state === "failed" && (
        <div className={`${classes.result} ${classes.bad}`} role="alert">
          <h2>Not connected yet</h2>
          <p>
            <RichText text={outcome.message} />
          </p>
          <p>Nothing was saved. Correct it and try again.</p>
        </div>
      )}
      <div className={classes.actions}>
        <Button disabled={isWorking} type="submit">
          {isWorking ? "Testing…" : "Test and save"}
        </Button>
        {outcome.state === "failed" && outcome.canSkip && (
          <Button
            buttonStyle="none"
            onClick={() => void send(true)}
            type="button"
          >
            Save it anyway
          </Button>
        )}
        <Link to={credentials}>Leave without connecting</Link>
      </div>
      <p className={classes.help}>
        {guide.test} The token or key is kept where nobody can read it, not even
        here.
      </p>
    </form>
  );
};

const answersToKeep = (guide: SetupGuide, answers: Answers): Answers =>
  Object.fromEntries(
    Object.entries(answers).filter(
      ([name]) => !guide.boxes.find((box) => box.name === name)?.secret,
    ),
  );

const ChooseView: React.FC<{ classes: Record<string, string> }> = ({
  classes,
}) => {
  const { routes } = useConfig();
  return (
    <>
      <p>
        Choose what your pipelines work with. We show you every click, also in
        the other system.
      </p>
      <ul className={classes.cards}>
        {SETUP_GUIDES.map(({ id, label, purpose }) => (
          <li key={id}>
            <Link to={`${routes.admin}${CONNECT_PATH}/new/${id}`}>
              <strong>{label}</strong>
              {purpose}
            </Link>
          </li>
        ))}
        <li>
          <Link
            to={`${routes.admin}/collections/${PIPELINE_CREDENTIALS_SLUG}/create`}
          >
            <strong>Another system and manual setup</strong>
            Opens the form with all the settings, for any system. Also for Jira,
            GitLab, GitHub or Azure DevOps on your own server.
          </Link>
        </li>
      </ul>
    </>
  );
};

type Found = {
  guide: SetupGuide;
  id: string;
  name: string;
  answers: Answers;
};

/** `/connect-system`, then nothing, `/new/<guide>` or `/<credential>`. */
const ConnectPage: React.FC = () => {
  const classes = useStyles();
  const { routes, serverURL } = useConfig();
  const { permissions } = useAuth();
  const { setStepNav } = useStepNav();
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const [first, second] = pathname
    .slice(pathname.indexOf(CONNECT_PATH) + CONNECT_PATH.length)
    .split("/")
    .filter(Boolean);
  const id = first && first !== "new" ? first : undefined;
  const chosen = first === "new" ? SetupGuideOf(second) : undefined;
  const [found, setFound] = useState<Found | null>(null);
  const [error, setError] = useState("");
  const mayCreate = Boolean(
    (permissions as any)?.collections?.[PIPELINE_CREDENTIALS_SLUG]?.create
      ?.permission,
  );
  const guide = found?.guide || chosen;
  const guideLabel = guide?.label;

  useEffect(() => {
    setStepNav([
      {
        label: "Pipeline credentials",
        url: `${routes.admin}/collections/${PIPELINE_CREDENTIALS_SLUG}`,
      },
      {
        label: "Connect a system",
        url: `${routes.admin}${CONNECT_PATH}`,
      },
      ...(guideLabel ? [{ label: guideLabel }] : []),
    ]);
  }, [guideLabel, routes.admin, setStepNav]);

  useEffect(() => {
    setFound(null);
    setError("");
    if (!id) {
      return undefined;
    }
    let isCurrent = true;
    fetch(
      `${serverURL}${routes.api}/${PIPELINE_CREDENTIALS_SLUG}/${encodeURIComponent(id)}?depth=0`,
      { credentials: "include" },
    )
      .then(async (response) => {
        const doc = response.ok ? await response.json() : null;
        if (!isCurrent) return;
        const its = SetupGuideOf(doc?.guide);
        if (its) {
          setFound({
            guide: its,
            id,
            name: doc.name,
            answers: doc.guideAnswers || {},
          });
        } else if (doc) {
          navigate(
            `${routes.admin}/collections/${PIPELINE_CREDENTIALS_SLUG}/${id}`,
            { replace: true },
          );
        } else {
          setError(
            "This doesn't exist any more, or it belongs to somebody else. Ask the person who sent you the address.",
          );
        }
      })
      .catch(() => {
        if (isCurrent) {
          setError("Mzinga doesn't answer. Reload the page to try again.");
        }
      });
    return () => {
      isCurrent = false;
    };
  }, [id, navigate, routes.admin, routes.api, serverURL]);

  return (
    <DefaultTemplate>
      <Gutter>
        <div className={classes.page}>
          <h1>{guide ? `Connect ${guide.label}` : "Connect a system"}</h1>
          {error ? (
            <p role="alert">{error}</p>
          ) : id && !found ? (
            <p>Loading…</p>
          ) : !id && !mayCreate ? (
            <p>You may not connect systems. Ask an administrator of Mzinga.</p>
          ) : guide ? (
            <GuideView
              classes={classes}
              guide={guide}
              id={found?.id}
              key={found?.id || guide.id}
              saved={found?.answers}
              savedName={found?.name}
            />
          ) : (
            <ChooseView classes={classes} />
          )}
        </div>
      </Gutter>
    </DefaultTemplate>
  );
};

/** Whoever opens the link of an assistant may have to log in first. */
const ConnectSystemView: React.FC = () => {
  const { user } = useAuth();
  const { routes } = useConfig();
  const { pathname } = useLocation();
  if (user) {
    return <ConnectPage />;
  }
  // Not known yet
  if (user === undefined) {
    return null;
  }
  const back = encodeURIComponent(pathname.slice(routes.admin.length));
  return <Navigate replace to={`${routes.admin}/login?redirect=${back}`} />;
};

export default ConnectSystemView;
