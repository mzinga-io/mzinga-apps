import React from "react";
import DeletedDefinitions from "./DeletedDefinitions";
import RestartPending from "./RestartPending";

/** Above the Custom Entities list, aligned with it. */
const CustomEntitiesListHeader: React.FC = () => (
  <div style={{ padding: "0 var(--gutter-h)" }}>
    <RestartPending />
    <DeletedDefinitions />
  </div>
);

export default CustomEntitiesListHeader;
