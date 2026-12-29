import { Button } from "mzinga/components/elements";
import {
  useAuth,
  useConfig,
  useDocumentInfo,
} from "mzinga/components/utilities";
import React, { useEffect, useState } from "react";
import { Link } from "react-router";
import {
  SECOND_STEP_PATH,
  type SecondStepMethod,
} from "../../secondStep/SecondStepModel";

const NAMES: Record<SecondStepMethod, string> = {
  app: "authenticator app",
  email: "code by email",
};
const box: React.CSSProperties = {
  border: "1px solid var(--theme-elevation-150)",
  padding: "16px",
  marginBottom: "24px",
};

/** On the own account a link to the page; for administrators the way out for others. */
const SecondStepField: React.FC = () => {
  const { serverURL, routes } = useConfig();
  const { id } = useDocumentInfo();
  const { user } = useAuth();
  const [methods, setMethods] = useState<SecondStepMethod[] | null>(null);
  const [message, setMessage] = useState("");
  const isOwn = Boolean(id) && String(id) === String(user?.id);
  const isAdmin = Boolean((user as any)?.roles?.includes("admin"));
  const base = `${serverURL}${routes.api}/users`;
  const address = isOwn
    ? `${base}${SECOND_STEP_PATH}`
    : `${base}/${id}${SECOND_STEP_PATH}`;
  const isShown = Boolean(id) && (isOwn || isAdmin);

  useEffect(() => {
    if (!isShown) return undefined;
    let isCurrent = true;
    fetch(address, { credentials: "include" })
      .then((response) => (response.ok ? response.json() : null))
      .then((state) => {
        if (isCurrent && state && state.ownPassword !== false) {
          setMethods(state.methods);
        }
      })
      .catch(() => undefined);
    return () => {
      isCurrent = false;
    };
  }, [address, isShown]);

  if (!isShown || !methods) {
    return null;
  }
  const reset = async () => {
    if (
      !window.confirm(
        "Turn off the second step of this person? Do it only when you are sure that they asked for it themselves.",
      )
    ) {
      return;
    }
    const response = await fetch(`${address}/reset`, {
      method: "POST",
      credentials: "include",
    }).catch(() => null);
    const body = await response?.json().catch(() => null);
    if (response?.ok) setMethods([]);
    setMessage(
      body?.message ||
        body?.errors?.[0]?.message ||
        "Mzinga doesn't answer. Try again.",
    );
  };
  return (
    <div style={box}>
      <strong>Second step at login: {methods.length ? "on" : "off"}</strong>
      <p style={{ margin: "8px 0" }}>
        {methods.length
          ? methods.map((method) => NAMES[method]).join(" and ")
          : "Only the password protects this account."}
      </p>
      {isOwn ? (
        <Link to={`${routes.admin}${SECOND_STEP_PATH}`}>
          {methods.length ? "Change it" : "Set it up"}
        </Link>
      ) : (
        methods.length > 0 && (
          <Button
            buttonStyle="secondary"
            onClick={() => void reset()}
            size="small"
          >
            Turn off: phone and recovery codes are lost
          </Button>
        )
      )}
      {message && <p role="status">{message}</p>}
    </div>
  );
};

export default SecondStepField;
