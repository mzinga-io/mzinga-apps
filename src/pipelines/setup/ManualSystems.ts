import type { CredentialType } from "../CredentialModel";
import { AZURE_DEVOPS_SCOPE, GRAPH_SCOPE, SetupGuideOf } from "./SetupGuides";

/**
 * Systems to choose from in the form of a credential, for whoever sets it up
 * without a guide: on an own server, or signed in to in another way. Choosing
 * one fills in what is always the same. In every text, `code` between
 * backticks and **bold** between asterisks.
 * No Mzinga imports: also used by the admin bundle.
 */
export type ManualSystem = {
  id: string;
  label: string;
  /** Systems of the work tools that it is for. */
  systems: string[];
  type: CredentialType;
  /** What to enter, and where it comes from. */
  note: string;
  /** Of the field for the address. */
  example: string;
  isOwnServer?: true;
  /** Fields of the form that are always the same. */
  values?: Record<string, string>;
};

const ENTRA =
  "**Token URL:** `https://login.microsoftonline.com/<tenant ID>/oauth2/v2.0/token`. **Client ID** and **Client secret** come from the app registration in Microsoft Entra ID.";

export const MANUAL_SYSTEMS: ManualSystem[] = [
  {
    id: "jira",
    label: "Jira, in the cloud",
    systems: ["jira", "jiraService"],
    type: "basic",
    note: "**User name** is the email address of the account, **Password** is an API token of it.",
    example: "https://example.atlassian.net",
  },
  {
    id: "jira-server",
    label: "Jira, on your own server (Data Center)",
    systems: ["jira", "jiraService"],
    type: "bearer",
    note: "**Token** is a personal access token: in Jira, click your picture, then **Profile** > **Personal access tokens**. In a pipeline, the operation that searches for issues only works in the cloud. Use the step **API call** for a search, with the same credential.",
    example: "https://jira.example.com",
    isOwnServer: true,
  },
  {
    id: "azure-devops",
    label: "Azure DevOps, with a personal access token",
    systems: ["azureDevOps"],
    type: "basic",
    note: "**Password** is the personal access token. The user name can be anything. The address has the organization and the project.",
    example: "https://dev.azure.com/example-org/example-project",
    values: { username: "mzinga" },
  },
  {
    id: "azure-devops-application",
    label: "Azure DevOps, with an application",
    systems: ["azureDevOps"],
    type: "oauth2",
    note: `${ENTRA} The address has the organization and the project.`,
    example: "https://dev.azure.com/example-org/example-project",
    values: { scope: AZURE_DEVOPS_SCOPE, clientAuthentication: "body" },
  },
  {
    id: "azure-devops-server",
    label: "Azure DevOps Server, on your own server",
    systems: ["azureDevOps"],
    type: "basic",
    note: "**Password** is a personal access token. The user name can be anything. The address has the collection and the project.",
    example: "https://devops.example.com/DefaultCollection/example-project",
    isOwnServer: true,
    values: { username: "mzinga" },
  },
  {
    id: "github",
    label: "GitHub, on github.com",
    systems: ["github"],
    type: "bearer",
    note: "**Token** is a personal access token.",
    example: "https://api.github.com",
    values: { systemAddress: "https://api.github.com" },
  },
  {
    id: "github-server",
    label: "GitHub Enterprise Server, on your own server",
    systems: ["github"],
    type: "bearer",
    note: "**Token** is a personal access token of your server. The address ends in `/api/v3`.",
    example: "https://github.example.com/api/v3",
    isOwnServer: true,
  },
  {
    id: "gitlab",
    label: "GitLab, on gitlab.com",
    systems: ["gitlab"],
    type: "bearer",
    note: "**Token** is an access token of a person, project or group with the scope `api`, or `read_api` to only read.",
    example: "https://gitlab.com",
    values: { systemAddress: "https://gitlab.com" },
  },
  {
    id: "gitlab-server",
    label: "GitLab, on your own server",
    systems: ["gitlab"],
    type: "bearer",
    note: "**Token** is an access token of a person, project or group on your server, with the scope `api`, or `read_api` to only read. The address is what you open GitLab at, without a project.",
    example: "https://gitlab.example.com",
    isOwnServer: true,
  },
  {
    id: "slack",
    label: "Slack",
    systems: ["slack"],
    type: "bearer",
    note: "**Token** is the bot token of a Slack app in your workspace. It begins with `xoxb-`.",
    example: "https://slack.com/api",
    values: { systemAddress: "https://slack.com/api" },
  },
  {
    id: "teams-send",
    label: "Microsoft Teams, send messages",
    systems: ["teamsSend"],
    type: "api-key",
    note: "A workflow in Teams gives you one long address. What comes after `sig=` goes in **Key**, the rest, without `&sig=…`, is the address.",
    example:
      "https://example.environment.api.powerplatform.com/powerautomate/…?api-version=1",
    values: { sendIn: "query", sendName: "sig", sendPrefix: "" },
  },
  {
    id: "teams-read",
    label: "Microsoft Graph: email, Teams, SharePoint and more",
    systems: ["teamsRead"],
    type: "oauth2",
    note: `${ENTRA} What it can do, for example send email, follows from the **application permissions** of the app registration.`,
    example: "https://graph.microsoft.com/v1.0",
    values: {
      systemAddress: "https://graph.microsoft.com/v1.0",
      scope: GRAPH_SCOPE,
      clientAuthentication: "body",
    },
  },
  {
    id: "salesforce",
    label: "Salesforce",
    systems: ["salesforce"],
    type: "oauth2",
    note: "The address is your My Domain. **Token URL** is the same with `/services/oauth2/token` at the end. **Client ID** and **Client secret** are the consumer key and secret of an app with the client credentials flow.",
    example: "https://example.my.salesforce.com",
  },
  {
    id: "hubspot",
    label: "HubSpot",
    systems: ["hubspot"],
    type: "bearer",
    note: "**Token** is a service key, or the access token of a private app.",
    example: "https://api.hubapi.com",
    values: { systemAddress: "https://api.hubapi.com" },
  },
  {
    id: "dynamics",
    label: "Dynamics 365",
    systems: ["dynamics"],
    type: "oauth2",
    note: `${ENTRA} **Scope** is the address with \`/.default\` at the end.`,
    example: "https://example.crm4.dynamics.com",
    values: { clientAuthentication: "body" },
  },
  {
    id: "servicenow",
    label: "ServiceNow, with an application",
    systems: ["serviceNow"],
    type: "oauth2",
    note: "**Token URL** is the address with `/oauth_token.do` at the end. **Client ID** and **Client secret** come from its application registry.",
    example: "https://example.service-now.com",
    values: { clientAuthentication: "body" },
  },
  {
    id: "servicenow-user",
    label: "ServiceNow, with a user",
    systems: ["serviceNow"],
    type: "basic",
    note: "Name and password of an integration user.",
    example: "https://example.service-now.com",
  },
];

export const ManualSystemOf = (id: unknown): ManualSystem | undefined =>
  MANUAL_SYSTEMS.find((system) => system.id === id);

/** What the form sets for a system, and empties of the one chosen before. */
export const FormValuesOf = (
  chosen: ManualSystem | undefined,
  before: ManualSystem | undefined,
): Record<string, unknown> => ({
  ...Object.fromEntries(
    Object.keys(before?.values ?? {}).map((name) => [
      name,
      { sendIn: "header", sendName: "Authorization" }[name] ??
        (name === "clientAuthentication" ? "basic" : ""),
    ]),
  ),
  ...(chosen ? { type: chosen.type, ...chosen.values } : {}),
});

/** Work tools that a credential is for, or undefined when nobody said it. */
export const SystemsOf = (credential: {
  guide?: unknown;
  system?: unknown;
}): string[] | undefined =>
  (SetupGuideOf(credential.guide) ?? ManualSystemOf(credential.system))
    ?.systems;
