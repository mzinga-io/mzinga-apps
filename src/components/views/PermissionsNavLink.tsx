import { NavGroup } from "mzinga/components/elements";
import { useAuth, useConfig } from "mzinga/components/utilities";
import React from "react";
import { NavLink } from "react-router-dom";

/** "Access control > Permissions" in the backoffice menu, for admins only. */
const PermissionsNavLink: React.FC = () => {
  const { user } = useAuth();
  const {
    routes: { admin },
  } = useConfig();
  if (!(user?.roles as string[] | undefined)?.includes("admin")) {
    return null;
  }
  return (
    <NavGroup label="Access control">
      <NavLink
        activeClassName="active"
        className="nav__link"
        id="nav-permissions"
        to={`${admin}/permissions`}
      >
        <span className="nav__link-icon" />
        <span className="nav__link-label">Permissions</span>
      </NavLink>
    </NavGroup>
  );
};

export default PermissionsNavLink;
