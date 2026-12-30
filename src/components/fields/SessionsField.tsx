import {
  useAuth,
  useConfig,
  useDocumentInfo,
} from "mzinga/components/utilities";
import React from "react";
import { Link } from "react-router";
import { SESSIONS_PATH } from "../../sessions/SessionModel";

/** On the form of a user: the way to the sessions of this person. */
const SessionsField: React.FC = () => {
  const { routes } = useConfig();
  const { id } = useDocumentInfo();
  const { user } = useAuth();
  const isOwn = String(id) === String(user?.id);
  const isAdmin = Boolean((user as any)?.roles?.includes("admin"));
  if (!id || (!isOwn && !isAdmin)) {
    return null;
  }
  return (
    <p style={{ marginBottom: "24px" }}>
      <Link
        to={`${routes.admin}${SESSIONS_PATH}${
          isOwn ? "" : `?user=${encodeURIComponent(String(id))}`
        }`}
      >
        {isOwn ? "Where you are logged in" : "Where this person is logged in"}
      </Link>
    </p>
  );
};

export default SessionsField;
