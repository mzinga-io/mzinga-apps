import { NavGroup } from "mzinga/components/elements";
import { useAuth, useConfig } from "mzinga/components/utilities";
import React from "react";
import { API_DOCS_PATH, ApiDocsAccess } from "../../apiDocs/ApiDocsAccess";

/** "API > Documentation" in the backoffice menu, for admins and editors. */
const ApiDocsNavLink: React.FC = () => {
  const { user } = useAuth();
  const { serverURL } = useConfig();
  if (!ApiDocsAccess.CanOpen(user)) {
    return null;
  }
  return (
    <NavGroup label="API">
      {/* A page of the server, not of the admin UI: a plain link, in a new tab. */}
      <a
        className="nav__link"
        href={`${serverURL}${API_DOCS_PATH}`}
        id="nav-api-docs"
        rel="noreferrer"
        target="_blank"
      >
        <span className="nav__link-icon" />
        <span className="nav__link-label">Documentation</span>
      </a>
    </NavGroup>
  );
};

export default ApiDocsNavLink;
