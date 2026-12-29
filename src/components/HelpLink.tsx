import { useConfig } from "mzinga/components/utilities";
import type { Field } from "mzinga/types";
import React from "react";
import { HELP_TITLES, HelpPath } from "../help/HelpPaths";
import type { HelpId } from "../help/HelpPaths";

/** Opens a help page of the backoffice in a new tab. */
const HelpLink: React.FC<{ page: HelpId }> = ({ page }) => {
  const { serverURL } = useConfig();
  return (
    <p style={{ margin: "0 0 var(--base)" }}>
      <a
        href={`${serverURL}${HelpPath(page)}`}
        target="_blank"
        rel="noopener noreferrer"
      >
        Help: {HELP_TITLES[page].toLowerCase().replace(/^api/, "API")}
      </a>
    </p>
  );
};

/** For `admin.components.BeforeListTable`: between the filters and the list. */
export const HelpInList = (page: HelpId): React.FC => {
  const Help: React.FC = () => <HelpLink page={page} />;
  return Help;
};

/** The link at the top of a form. It has no data. */
export const HelpField = (page: HelpId): Field => ({
  name: "help",
  type: "ui",
  admin: { components: { Field: HelpInList(page) } },
});

export default HelpLink;
