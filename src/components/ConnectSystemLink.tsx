import { useFormFields } from "mzinga/components/forms";
import { useConfig, useDocumentInfo } from "mzinga/components/utilities";
import React from "react";
import { Link } from "react-router";
import { CONNECT_PATH, SetupGuideOf } from "../pipelines/setup/SetupGuides";

const Banner: React.FC<{ text: string; label: string; to: string }> = ({
  text,
  label,
  to,
}) => {
  const { routes } = useConfig();
  return (
    <div
      className="connect-system-link"
      style={{
        display: "flex",
        flexWrap: "wrap",
        alignItems: "center",
        gap: "0.75rem 1.5rem",
        margin: "0 0 var(--base)",
        padding: "1rem 1.25rem",
        background: "var(--theme-elevation-50)",
        border: "1px solid var(--theme-elevation-150)",
      }}
    >
      <span>{text}</span>
      <Link to={`${routes.admin}${CONNECT_PATH}${to}`}>
        <strong>{label}</strong>
      </Link>
    </div>
  );
};

/** Above the list of credentials. */
const ConnectSystemLink: React.FC = () => (
  <Banner
    text="Jira, Azure DevOps, GitHub, GitLab, Slack, Microsoft Teams, or email and SharePoint of Microsoft 365? We show you every click."
    label="Connect a system step by step"
    to=""
  />
);

/** At the top of a credential, new or made by a guide. */
export const ConnectSystemField: React.FC = () => {
  const { id } = useDocumentInfo();
  const guide = SetupGuideOf(
    useFormFields(([fields]) => fields.guide?.value) as string,
  );
  const missing = useFormFields(([fields]) => fields.missingSecrets?.value);
  if (!id) {
    return <ConnectSystemLink />;
  }
  if (!guide) {
    return null;
  }
  return Array.isArray(missing) && missing.length ? (
    <Banner
      text={`${guide.label} isn't connected yet. You don't have to fill in this form.`}
      label="Continue step by step"
      to={`/${id}`}
    />
  ) : (
    <Banner
      text={`${guide.label}: has the token or key ended?`}
      label="Renew it step by step"
      to={`/${id}`}
    />
  );
};

export default ConnectSystemLink;
