import { Button, Gutter } from "mzinga/components/elements";
import { useStepNav } from "mzinga/components/hooks";
import { DefaultTemplate } from "mzinga/components/templates";
import { useAuth, useConfig } from "mzinga/components/utilities";
import React, { useCallback, useEffect, useState } from "react";
import { createUseStyles } from "react-jss";
import { Link, Navigate, useLocation } from "react-router";
import { ASSISTANTS_SLUG } from "../../mcp/signin/SignInModel";
import {
  type AssistantView,
  SESSIONS_PATH,
  type SessionList,
  type SessionView,
} from "../../sessions/SessionModel";
import { NO_ANSWER, useSend } from "../SecondStepSetup";

const useStyles = createUseStyles({
  page: {
    "& h1": { fontSize: "1.8rem", lineHeight: 1.25, marginBottom: "0.5rem" },
    "& h2": { fontSize: "1.3rem", margin: "2rem 0 0.5rem" },
  },
  tabs: {
    display: "flex",
    flexWrap: "wrap",
    gap: "0.5rem 1.5rem",
    margin: "1rem 0",
    "& [aria-current]": { fontWeight: 600, textDecoration: "none" },
  },
  card: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: "0.5rem 1.5rem",
    padding: "1rem",
    marginBottom: "0.75rem",
    border: "1px solid var(--theme-elevation-150)",
    "& p": { margin: "0.2rem 0", overflowWrap: "anywhere" },
    "& > div": { flex: "1 1 18rem", minWidth: 0 },
    "& .btn": { margin: 0 },
  },
  here: { fontWeight: 600 },
  bad: { color: "var(--theme-error-600)", fontWeight: 600 },
});

const STEPS = {
  app: "and a code from the app",
  email: "and a code by email",
  recovery: "and a recovery code",
  setup: "and set up the second step",
} as const;

export const HowOf = ({
  method,
  step,
}: Pick<SessionView, "method" | "step">): string => {
  if (method === "password") {
    return `Password${step ? ` ${STEPS[step]}` : ""}`;
  }
  return method === "external"
    ? "External login provider"
    : "Not recorded: a login from before Mzinga kept sessions, or a link for a new password";
};

const LEVELS: Record<string, string> = {
  read: "may only look",
  content: "may look and change content",
  administration: "may do everything the person can",
};

const at = (date: string | null) =>
  date ? new Date(date).toLocaleString() : "never";

type Who = { user?: string; everybody?: boolean };

const Page: React.FC<{ who: Who; isAdmin: boolean; ownId: string }> = ({
  who: { user, everybody },
  isAdmin,
  ownId,
}) => {
  const classes = useStyles();
  const { serverURL, routes } = useConfig();
  const send = useSend();
  const [list, setList] = useState<SessionList | null>(null);
  const [page, setPage] = useState(1);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [isBusy, setIsBusy] = useState(false);
  const isOwn = !everybody && (!user || user === ownId);
  const { setStepNav } = useStepNav();
  useEffect(() => setStepNav([{ label: "Sessions" }]), [setStepNav]);

  const load = useCallback(async () => {
    const query = new URLSearchParams({
      page: String(page),
      ...(user ? { user } : {}),
      ...(everybody ? { everybody: "true" } : {}),
    });
    try {
      const response = await fetch(
        `${serverURL}${routes.api}/users${SESSIONS_PATH}?${query}`,
        { credentials: "include" },
      );
      const body = await response.json();
      if (response.ok) {
        setList(body);
        setError("");
      } else {
        setError(body?.errors?.[0]?.message || NO_ANSWER);
      }
    } catch {
      setError(NO_ANSWER);
    }
  }, [everybody, page, routes.api, serverURL, user]);
  useEffect(() => void load(), [load]);

  /** The own login is over: the login page is next. */
  const leave = () => window.location.assign(`${routes.admin}/login`);

  const act = async (
    path: string,
    body: object,
    done: (answer: any) => string,
    endsThisOne: boolean,
  ) => {
    setIsBusy(true);
    setMessage("");
    const answer = await send(`${SESSIONS_PATH}${path}`, body);
    if (answer.ok && endsThisOne) {
      leave();
      return;
    }
    setIsBusy(false);
    await load();
    setError(answer.message);
    if (answer.ok) setMessage(done(answer.body));
  };
  const endOne = (session: SessionView) => {
    if (
      session.isCurrent &&
      !window.confirm("This is where you are now. Log out here?")
    ) {
      return;
    }
    void act(
      `/${encodeURIComponent(session.id)}/end`,
      {},
      () => "The session is over.",
      session.isCurrent,
    );
  };
  const endAll = (keepThisOne: boolean) => {
    const whose = everybody
      ? "of everybody"
      : isOwn
        ? "of your account"
        : "of this person";
    if (
      !window.confirm(
        `End ${keepThisOne ? "all other" : "all"} sessions ${whose}? Connected assistants lose their access, too.`,
      )
    ) {
      return;
    }
    void act(
      "/end-all",
      {
        ...(user ? { user } : {}),
        ...(everybody ? { everybody } : {}),
        keepThisOne,
      },
      ({ sessions, assistants }) =>
        `Ended: ${sessions} sessions and ${assistants} assistants.`,
      !keepThisOne && isOwn,
    );
  };
  const disconnect = async ({ id, name }: AssistantView) => {
    if (!window.confirm(`Disconnect ${name}?`)) {
      return;
    }
    const response = await fetch(
      `${serverURL}${routes.api}/${ASSISTANTS_SLUG}/${id}`,
      { method: "DELETE", credentials: "include" },
    ).catch(() => null);
    await load();
    setMessage(response?.ok ? "The assistant is disconnected." : "");
    if (!response?.ok) setError(NO_ANSWER);
  };

  const base = `${routes.admin}${SESSIONS_PATH}`;
  const tab = (to: string, label: string, isHere: boolean) => (
    <Link aria-current={isHere ? "page" : undefined} to={to}>
      {label}
    </Link>
  );
  const nameOf = (person: SessionView["user"]) => person.email || person.id;
  return (
    <div className={classes.page}>
      <h1>
        {everybody
          ? "Where everybody is logged in"
          : isOwn
            ? "Where you are logged in"
            : "Where this person is logged in"}
      </h1>
      <p>
        {isOwn
          ? "Don't you know one of them? End it, then change your password."
          : "An ended session is over at once. The person can log in again: to prevent it, set Account expires on the user."}
      </p>
      {isAdmin && (
        <nav aria-label="Whose sessions" className={classes.tabs}>
          {tab(base, "My sessions", isOwn)}
          {tab(`${base}?everybody=true`, "Everybody", Boolean(everybody))}
          {!isOwn && !everybody && (
            <span aria-current="page">
              {list?.sessions[0] ? nameOf(list.sessions[0].user) : "One person"}
            </span>
          )}
        </nav>
      )}
      <div aria-live="polite">
        {message && <p>{message}</p>}
        {error && (
          <p className={classes.bad} role="alert">
            {error}
          </p>
        )}
      </div>
      {!list && !error && <p>Loading…</p>}
      {list && (
        <>
          {list.sessions.map((session) => (
            <div
              className={classes.card}
              data-session={session.id}
              key={session.id}
            >
              <div>
                <p>
                  <strong>{session.device}</strong>
                  {session.isCurrent && (
                    <span className={classes.here}> · You are here</span>
                  )}
                </p>
                {!isOwn && <p>{nameOf(session.user)}</p>}
                <p>{HowOf(session)}</p>
                <p>
                  Since {at(session.startedAt)}
                  {session.ip && `, from ${session.ip}`}
                </p>
                <p>
                  Last used {at(session.lastSeenAt)}
                  {session.lastIp && `, from ${session.lastIp}`}
                </p>
              </div>
              <Button
                buttonStyle="secondary"
                disabled={isBusy}
                onClick={() => endOne(session)}
                size="small"
              >
                {session.isCurrent ? "Log out here" : "End this session"}
              </Button>
            </div>
          ))}
          {!list.sessions.length && <p>There are no open sessions.</p>}
          {list.pages > 1 && (
            <p>
              <Button
                buttonStyle="secondary"
                disabled={page <= 1}
                onClick={() => setPage(page - 1)}
                size="small"
              >
                Newer
              </Button>{" "}
              Page {list.page} of {list.pages}{" "}
              <Button
                buttonStyle="secondary"
                disabled={page >= list.pages}
                onClick={() => setPage(page + 1)}
                size="small"
              >
                Older
              </Button>
            </p>
          )}
          {list.assistants.length > 0 && (
            <>
              <h2>Connected AI assistants</h2>
              {list.assistants.map((assistant) => (
                <div className={classes.card} key={assistant.id}>
                  <div>
                    <p>
                      <strong>{assistant.name}</strong>
                    </p>
                    {!isOwn && <p>{nameOf(assistant.user)}</p>}
                    <p>It {LEVELS[assistant.level] || assistant.level}.</p>
                    <p>
                      Since {at(assistant.startedAt)}. Last used{" "}
                      {at(assistant.lastSeenAt)}.
                    </p>
                  </div>
                  <Button
                    buttonStyle="secondary"
                    disabled={isBusy}
                    onClick={() => void disconnect(assistant)}
                    size="small"
                  >
                    Disconnect
                  </Button>
                </div>
              ))}
            </>
          )}
          <div className={classes.tabs}>
            {(isOwn || everybody) && (
              <Button disabled={isBusy} onClick={() => endAll(true)}>
                End all other sessions
              </Button>
            )}
            {!everybody && (
              <Button
                buttonStyle={isOwn ? "secondary" : "primary"}
                disabled={isBusy}
                onClick={() => endAll(false)}
              >
                {isOwn ? "End all, also here" : "End all sessions"}
              </Button>
            )}
          </div>
        </>
      )}
    </div>
  );
};

/** Each person sees the own sessions, administrators those of everybody. */
const SessionsView: React.FC = () => {
  const { user } = useAuth();
  const { routes } = useConfig();
  const { search } = useLocation();
  if (user === undefined) {
    return null;
  }
  if (!user) {
    return (
      <Navigate
        replace
        to={`${routes.admin}/login?redirect=${encodeURIComponent(`${SESSIONS_PATH}${search}`)}`}
      />
    );
  }
  const query = new URLSearchParams(search);
  const isAdmin = Boolean((user as any).roles?.includes("admin"));
  const who: Who = isAdmin
    ? {
        user: query.get("user") || undefined,
        everybody: query.get("everybody") === "true",
      }
    : {};
  return (
    <DefaultTemplate>
      <Gutter>
        <Page
          isAdmin={isAdmin}
          // Another person starts again at the first page.
          key={search}
          ownId={String(user.id)}
          who={who}
        />
      </Gutter>
    </DefaultTemplate>
  );
};

export default SessionsView;
