import { NavGroup } from "mzinga/components/elements";
import { useAuth, useConfig } from "mzinga/components/utilities";
import React from "react";
import { NavLink } from "react-router";
import { SESSIONS_PATH } from "../../sessions/SessionModel";

/** "Your account > Sessions" in the backoffice menu, for everybody. */
const SessionsNavLink: React.FC = () => {
  const { user } = useAuth();
  const {
    routes: { admin },
  } = useConfig();
  if (!user) {
    return null;
  }
  return (
    <NavGroup label="Your account">
      <NavLink
        className="nav__link"
        id="nav-sessions"
        to={`${admin}${SESSIONS_PATH}`}
      >
        <span className="nav__link-icon" />
        <span className="nav__link-label">Sessions</span>
      </NavLink>
    </NavGroup>
  );
};

export default SessionsNavLink;
