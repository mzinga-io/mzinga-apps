import React from "react";

type Actor = { type?: string; id?: string; label?: string };

/** Who did it, in the audit log's list: the name, or "system" and "anonymous". */
const AuditActorCell: React.FC<{ cellData?: Actor }> = ({ cellData }) => {
  const { id, label, type } = cellData || {};
  const name = label || id;
  if (!name) {
    return <span>{type || ""}</span>;
  }
  return (
    <span title={id}>
      {name}
      {type && type !== "user" ? ` (${type})` : ""}
    </span>
  );
};

export default AuditActorCell;
