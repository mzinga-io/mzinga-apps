import type { CredentialType } from "../CredentialModel";

/**
 * Connects a system step by step, for somebody who has never done it: what to
 * click over there, and one box for each thing to bring back. The type of
 * credential, servers, headers and so on follow from that. In every text,
 * `code` between backticks and **bold** between asterisks.
 * No Mzinga imports: also used by the admin bundle and by MCP.
 */
export type Answers = Record<string, string>;
export type Read = { value: string } | { problem: string };

export type SetupBox = {
  name: string;
  /** As a question or a name that a beginner understands. */
  label: string;
  help?: string;
  example?: string;
  /** Only a person enters it, on the page. Never in the database or in MCP. */
  secret?: true;
  optional?: true;
  choices?: { value: string; label: string }[];
  /** Cleans what was pasted, or says what is wrong with it. */
  read: (value: string) => Read;
};

export type SetupStep = {
  text: string;
  link?: { label: string; url: string };
  /** Shown below the text. */
  boxes?: string[];
};

export type SetupGuide = {
  id: string;
  label: string;
  purpose: string;
  /** Systems of the work tools that it is for. */
  systems: string[];
  type: CredentialType;
  /** What the form offers for the same system, on an own server if possible. */
  manualSystem: string;
  /** Of the new credential; a number follows when it is taken. */
  credentialName: string;
  boxes: SetupBox[];
  steps: (answers: Answers) => SetupStep[];
  /** What the test does, before somebody clicks. */
  test: string;
  /** For the administrator of the other system, when one may be needed. */
  adminText?: (answers: Answers, page: string) => string;
  /** The fields of the credential, as far as the answers are there. */
  credential: (answers: Answers) => Record<string, unknown>;
};

const GUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

const urlOf = (value: string): URL | null => {
  try {
    return new URL(/^[a-z]+:\/\//i.test(value) ? value : `https://${value}`);
  } catch {
    return null;
  }
};

/** Without the fields that aren't known yet. */
const known = (fields: Record<string, unknown>) =>
  Object.fromEntries(
    Object.entries(fields).filter(([, value]) => value !== undefined),
  );

const secretText =
  (what: string, check: (value: string) => string | null = () => null) =>
  (value: string): Read =>
    /\s/.test(value)
      ? {
          problem: `There is a space or a line break in it. Copy only the ${what}.`,
        }
      : value.length < 8
        ? { problem: `This is too short. Copy the whole ${what}.` }
        : ((problem) => (problem ? { problem } : { value }))(check(value));

const choiceBox = (
  name: string,
  label: string,
  uses: Record<string, string>,
): SetupBox => ({
  name,
  label,
  choices: Object.entries(uses).map(([value, text]) => ({
    value,
    label: text,
  })),
  read: (value) =>
    Object.prototype.hasOwnProperty.call(uses, value)
      ? { value }
      : { problem: "Choose one." },
});

// ---- Jira

const readJiraSite = (value: string): Read => {
  const url = urlOf(
    /^[a-z0-9-]+$/i.test(value) ? `${value}.atlassian.net` : value,
  );
  const host = url?.hostname ?? "";
  return /^[a-z0-9-]+\.atlassian\.net$/.test(host)
    ? { value: `https://${host}` }
    : {
        problem:
          "This isn't an address of Jira in the cloud: it ends in `.atlassian.net`. Open Jira in your browser and copy the address from the top. For Jira on your own server, click **Set it up manually** at the top of this page.",
      };
};

const readEmail = (value: string): Read =>
  /^[^\s@:]+@[^\s@:]+\.[^\s@:]+$/.test(value)
    ? { value }
    : {
        problem: "Enter an email address, such as `integration@example.com`.",
      };

const JIRA: SetupGuide = {
  id: "jira",
  label: "Jira",
  purpose:
    "Read, create and change issues, also of Jira Service Management. For Jira in the cloud.",
  systems: ["jira", "jiraService"],
  type: "basic",
  manualSystem: "jira-server",
  credentialName: "jira",
  boxes: [
    {
      name: "site",
      label: "What address do you open Jira at?",
      help: "Copy it from the top of your browser. Everything after `.atlassian.net` is left out by itself.",
      example: "https://example.atlassian.net",
      read: readJiraSite,
    },
    {
      name: "account",
      label: "Which account do the pipelines use? Its email address",
      help: "Its name will be on everything that the pipelines write in Jira. Best is an account made for this. Your own works too.",
      example: "integration@example.com",
      read: readEmail,
    },
    {
      name: "token",
      label: "The API token",
      secret: true,
      read: secretText("token"),
    },
  ],
  steps: ({ account }) => [
    { text: "Tell us about your Jira.", boxes: ["site", "account"] },
    {
      text: `Open the page for tokens and log in as ${account ? `**${account}**` : "that account"}. Check the picture at the top right: with another account, the token doesn't work. Atlassian may send a code to its mailbox.`,
      link: {
        label: "Open the tokens of Atlassian",
        url: "https://id.atlassian.com/manage-profile/security/api-tokens",
      },
    },
    {
      text: "Click **Create API token**. Don't take the button that says **with scopes**.",
    },
    {
      text: "Enter a name, such as `Mzinga`. Choose the last day that is possible, and note it: the token ends after a year at the latest, and then you do this again. Click **Create**.",
    },
    {
      text: "Click **Copy to clipboard**, come back here and paste it. Atlassian shows it only this once.",
      boxes: ["token"],
    },
  ],
  test: "Asks Jira who you are. It changes nothing.",
  credential: ({ site, account, token }) =>
    known({
      hosts: site && [new URL(site).hostname],
      systemAddress: site,
      username: account,
      password: token,
    }),
};

// ---- Azure DevOps

const readProject = (value: string): Read => {
  const url = urlOf(value);
  const parts = (url?.pathname ?? "").split("/").filter(Boolean);
  const old = /^([a-z0-9-]+)\.visualstudio\.com$/.exec(url?.hostname ?? "");
  const [organization, project] = old
    ? [old[1], parts[0] === "DefaultCollection" ? parts[1] : parts[0]]
    : url?.hostname === "dev.azure.com"
      ? parts
      : [];
  return organization && project && !project.startsWith("_")
    ? { value: `https://dev.azure.com/${organization}/${project}` }
    : organization
      ? {
          problem:
            "The project is missing. Open your **project** in Azure DevOps first, then copy the address.",
        }
      : {
          problem:
            "This isn't an address of Azure DevOps: it begins with `https://dev.azure.com/`. Open your project in your browser and copy the address from the top.",
        };
};

const PROJECT_BOX: SetupBox = {
  name: "project",
  label: "The address of your project in Azure DevOps",
  help: "Open the project in your browser and copy the address from the top. What is too much is left out by itself.",
  example: "https://dev.azure.com/example-org/example-project",
  read: readProject,
};

const USES = {
  workItems: "Work items: tasks, bugs, stories",
  code: "Code: pull requests and their comments",
  both: "Both",
};
const USE_BOX = choiceBox("use", "What will the pipelines work with?", USES);

const organizationOf = (project?: string): string | undefined =>
  project && new URL(project).pathname.split("/")[1];

const AZURE_DEVOPS: SetupGuide = {
  id: "azuredevops",
  label: "Azure DevOps",
  purpose: "Work items, pull requests and comments. With a token of a person.",
  systems: ["azureDevOps"],
  type: "basic",
  manualSystem: "azure-devops-server",
  credentialName: "azure-devops",
  boxes: [
    PROJECT_BOX,
    USE_BOX,
    {
      name: "token",
      label: "The token",
      secret: true,
      read: secretText("token"),
    },
  ],
  steps: ({ project, use }) => {
    const organization = organizationOf(project);
    return [
      {
        text: "Tell us about your Azure DevOps.",
        boxes: ["project", "use"],
      },
      {
        text: "Open the page for tokens. The name of the account that you are logged in with will be on everything that the pipelines write. If the button doesn't bring you to **Personal access tokens**: click the icon **User settings** next to your picture at the top right, then **Personal access tokens**.",
        link: {
          label: "Open the tokens of Azure DevOps",
          url: organization
            ? `https://dev.azure.com/${organization}/_usersSettings/tokens`
            : "https://dev.azure.com/",
        },
      },
      {
        text: `Click **New Token**. Enter a name, such as \`Mzinga\`. Under **Organization**, choose ${organization ? `**${decodeURIComponent(organization)}**` : "yours"}, not all of them. Choose the last day that is possible, and note it: then you do this again.`,
      },
      {
        text: `Under **Scopes**, leave **Custom defined**. ${[
          ...(use === "code"
            ? []
            : ["Find **Work Items** and tick **Read & write**."]),
          ...(use === "code" || use === "both"
            ? ["Find **Code** and tick **Read & write** and **Status**."]
            : []),
        ].join(" ")} Leave the rest empty.`,
      },
      {
        text: "Click **Create**, copy the token, come back here and paste it. Azure DevOps shows it only this once.",
        boxes: ["token"],
      },
    ];
  },
  test: "Reads from your project. It changes nothing.",
  credential: ({ project, token }) =>
    known({
      hosts: ["dev.azure.com"],
      systemAddress: project,
      // Azure DevOps doesn't look at it.
      username: "pat",
      password: token,
    }),
};

// ---- An application of Microsoft Entra

const guidBox = (name: string, label: string): SetupBox => ({
  name,
  label,
  example: "00000000-0000-0000-0000-000000000000",
  read: (value) =>
    GUID.test(value)
      ? { value: value.toLowerCase() }
      : {
          problem:
            "This isn't an ID: it looks like `00000000-0000-0000-0000-000000000000`.",
        },
});

const ENTRA_BOXES: SetupBox[] = [
  guidBox("client", "Application (client) ID"),
  guidBox("tenant", "Directory (tenant) ID"),
  {
    name: "secret",
    label: "The value of the client secret",
    secret: true,
    read: secretText("value", (value) =>
      GUID.test(value)
        ? "This is the **Secret ID**. Copy what is in the column **Value**. If it is hidden already, make a new client secret."
        : null,
    ),
  },
];

const ENTRA_STEPS: SetupStep[] = [
  {
    text: "Open Microsoft Entra and log in. Go to **Entra ID** > **App registrations** and click **New registration**. If you can't, you need an administrator: there is a text for them at the top of this page.",
    link: {
      label: "Open Microsoft Entra",
      url: "https://entra.microsoft.com/",
    },
  },
  {
    text: "Enter a name, such as `Mzinga pipelines`. Leave the rest as it is and click **Register**.",
  },
  {
    text: "You are now on the page **Overview** of the application. Copy these two from it:",
    boxes: ["client", "tenant"],
  },
  {
    text: "On the left, open **Certificates & secrets**, then **Client secrets** > **New client secret**. Choose the last day that is possible, note it, and click **Add**. Copy what is in the column **Value**, not the **Secret ID**. Microsoft shows it only this once.",
    boxes: ["secret"],
  },
];

const entraCredential = (
  { tenant, client, secret }: Answers,
  host: string,
  scope: string,
) => ({
  hosts: [host],
  tokenUrl: tenant && EntraTokenUrl(tenant),
  clientId: client,
  clientSecret: secret,
  scope,
  clientAuthentication: "body",
});

export const EntraTokenUrl = (tenant: string): string =>
  `https://login.microsoftonline.com/${tenant}/oauth2/v2.0/token`;
export const AZURE_DEVOPS_SCOPE =
  "499b84ac-1321-427f-aa17-267ca6975798/.default";
export const GRAPH_SCOPE = "https://graph.microsoft.com/.default";

const adminText = (page: string, wanted: string[]): string =>
  [
    "Hello,",
    "",
    "we would like to connect our Mzinga pipelines. For this we need an application in Microsoft Entra:",
    "",
    "1. In the Microsoft Entra admin center, open Entra ID > App registrations > New registration. Name: Mzinga pipelines. Leave the rest as it is.",
    "2. Under Certificates & secrets, add a client secret.",
    ...wanted.map((text, index) => `${index + 3}. ${text}`),
    "",
    `Please enter the two IDs and the value of the secret yourself on this page, if you have access to Mzinga: ${page}`,
    "If not, give me the value of the secret with a password manager, not in an email or a chat.",
    "",
    "Thank you!",
  ].join("\n");

const AZURE_DEVOPS_APP: SetupGuide = {
  id: "azuredevops-app",
  label: "Azure DevOps, with an application",
  purpose:
    "The same, without a person. For companies that don't allow personal access tokens. You need an administrator.",
  systems: ["azureDevOps"],
  type: "oauth2",
  manualSystem: "azure-devops-application",
  credentialName: "azure-devops-app",
  boxes: [PROJECT_BOX, USE_BOX, ...ENTRA_BOXES],
  steps: ({ project }) => [
    { text: "Tell us about your Azure DevOps.", boxes: ["project", "use"] },
    ...ENTRA_STEPS,
    {
      text: "Now the application needs a place in Azure DevOps. An administrator opens **Organization settings** > **Users** > **Add users**, enters the **name of the application**, chooses the access level **Basic** and adds it to your project.",
      link: {
        label: "Open the users of Azure DevOps",
        url: project
          ? `https://dev.azure.com/${organizationOf(project)}/_settings/users`
          : "https://dev.azure.com/",
      },
    },
  ],
  adminText: ({ project }, page) =>
    adminText(page, [
      `In Azure DevOps, open Organization settings > Users > Add users. Add the application by its name, with the access level Basic, to our project${project ? ` (${project})` : ""}.`,
    ]),
  test: "Reads from your project. It changes nothing.",
  credential: (answers) =>
    known({
      ...entraCredential(answers, "dev.azure.com", AZURE_DEVOPS_SCOPE),
      systemAddress: answers.project,
    }),
};

// ---- Microsoft Teams

/** Splits the address of a workflow: the part after `sig=` is the key. */
export const SplitWorkflow = (
  value: string,
): { address: string; key: string } | null => {
  const url = urlOf(value);
  const signature = /[?&]sig=([^&#]*)/.exec(url?.search ?? "")?.[1];
  if (!url || !signature) {
    return null;
  }
  let key: string;
  try {
    // Not URLSearchParams: it reads a plus as a space.
    key = decodeURIComponent(signature);
  } catch {
    return null;
  }
  const rest = url.search
    .slice(1)
    .split("&")
    .filter((part) => part && !part.startsWith("sig="))
    .join("&");
  return {
    address: `${url.origin}${url.pathname}${rest ? `?${rest}` : ""}`,
    key,
  };
};

const readWorkflow = (value: string): Read => {
  const url = urlOf(value);
  const host = url?.hostname ?? "";
  if (/(^|\.)webhook\.office\.com$/.test(host)) {
    return {
      problem:
        "This address is from an old **connector**, which Microsoft has ended. Make a workflow as described above.",
    };
  }
  if (
    url?.protocol !== "https:" ||
    !/\.(api\.powerplatform\.com|logic\.azure\.com)$/.test(host)
  ) {
    return {
      problem:
        "This isn't the address of a workflow. It is long, begins with `https://` and has `powerplatform.com` in it.",
    };
  }
  return SplitWorkflow(value)
    ? { value }
    : {
        problem:
          "The end is missing: there must be a part `sig=…`. Copy the whole address. If it never has that part, you chose another template: take **Send webhook alerts to a channel**.",
      };
};

const TEAMS_SEND: SetupGuide = {
  id: "teams-send",
  label: "Microsoft Teams: send messages",
  purpose: "Send messages to one channel. You don't need an administrator.",
  systems: ["teamsSend"],
  type: "api-key",
  manualSystem: "teams-send",
  credentialName: "teams-channel",
  boxes: [
    {
      name: "channel",
      label: "Which channel gets the messages?",
      help: "Only so that this page and the list of credentials can name it.",
      example: "Marketing > News",
      optional: true,
      read: (value) =>
        value.length <= 200 && !/[\p{Cc}{}]/u.test(value)
          ? { value }
          : { problem: "Use at most 200 letters, without { or }." },
    },
    {
      name: "workflow",
      label: "The address of the workflow, all of it",
      secret: true,
      read: readWorkflow,
    },
  ],
  steps: ({ channel }) => [
    { text: "Choose the channel.", boxes: ["channel"] },
    {
      text: `In Microsoft Teams, find ${channel ? `**${channel}**` : "the channel"} on the left. Click the three dots next to its name, then **Workflows**. If it isn't there, click **Apps** and search for \`Workflows\`.`,
    },
    {
      text: "Search for `webhook` and choose **Send webhook alerts to a channel**. Don't take the ones **from specific people** or **from people in an org**: Mzinga can't use them.",
    },
    {
      text: `Check that the team and the channel are right${channel ? ` (**${channel}**)` : ""} and click **Save**.`,
    },
    {
      text: "Teams now shows a long address. Copy **all of it**, come back here and paste it. Keep it to yourself: whoever has it can write to the channel.",
      boxes: ["workflow"],
    },
    {
      text: "The workflow belongs to you, and stops when your account does. Open it in **Workflows** and add a second owner. You can do this later.",
    },
  ],
  test: "Sends a short test message to the channel, so that you can see it.",
  credential: ({ workflow }) => {
    const split = workflow ? SplitWorkflow(workflow) : null;
    return known({
      hosts: split ? [new URL(split.address).hostname] : undefined,
      systemAddress: split?.address,
      sendIn: "query",
      sendName: "sig",
      apiKey: split?.key,
    });
  },
};

const readTeam = (value: string): Read => {
  const id = GUID.test(value)
    ? value
    : (urlOf(value)?.searchParams.get("groupId") ?? "");
  return GUID.test(id)
    ? { value: id.toLowerCase() }
    : {
        problem:
          "This isn't the link of a team. Click the three dots next to the name of the **team**, not of a channel, and choose **Get link to team**.",
      };
};

/**
 * One application for everything in Microsoft Graph: its permissions decide
 * what it can do. The id is from when it was only for Teams; credentials have it.
 */
const GRAPH: SetupGuide = {
  id: "teams-read",
  label: "Microsoft Graph: email, Teams, SharePoint and more",
  purpose:
    "Send and read email of Exchange Online, read the messages of Teams, and work with SharePoint, calendars and users. The permissions of the application decide what it can do. You need an administrator of Microsoft 365.",
  systems: ["teamsRead"],
  type: "oauth2",
  manualSystem: "teams-read",
  credentialName: "microsoft-graph",
  boxes: [
    {
      name: "team",
      label: "Only for Teams: the link of a team, to test with",
      help: "Leave it empty when you don't read messages of Teams. In Teams, click the three dots next to the name of the team, then **Get link to team**.",
      example: "https://teams.microsoft.com/l/team/…",
      optional: true,
      read: readTeam,
    },
    ...ENTRA_BOXES,
  ],
  steps: () => [
    ...ENTRA_STEPS,
    {
      text: "On the left, open **API permissions** > **Add a permission** > **Microsoft Graph** > **Application permissions**. Don't take **Delegated permissions**.",
    },
    {
      text: "Tick only what your pipelines need, then click **Add permissions**. To send email: `Mail.Send`. To read email: `Mail.Read`. To read messages of Teams: `Channel.ReadBasic.All` and `ChannelMessage.Read.All`. For calendars: `Calendars.ReadWrite`. For SharePoint: `Sites.Selected`. The help of **Pipeline credentials** has more of them. You can add others later: the credential stays the same.",
    },
    {
      text: "An administrator clicks **Grant admin consent** on the same page. Every line then has a green tick. Without this, nothing works.",
    },
    {
      text: "With `Mail.Send` or `Mail.Read`, the application can use **every mailbox** of your company. An administrator of Exchange can limit it to some: see the help.",
    },
    { text: "Do your pipelines read messages of Teams?", boxes: ["team"] },
  ],
  adminText: (_answers, page) =>
    adminText(page, [
      "Under API permissions, add the application permissions of Microsoft Graph (not delegated ones) for what we need, and delete the others from this list: Mail.Send to send email, Mail.Read to read it, Channel.ReadBasic.All and ChannelMessage.Read.All to read messages of Teams, Calendars.ReadWrite for calendars, Sites.Selected for SharePoint. Those for email open every mailbox: to limit them to some, use role based access control for applications in Exchange Online instead.",
      "On the same page, click Grant admin consent.",
    ]),
  test: "Signs in to Microsoft. With a team, it also reads the names of its channels and one message. It sends and changes nothing.",
  credential: (answers) =>
    known({
      ...entraCredential(answers, "graph.microsoft.com", GRAPH_SCOPE),
      systemAddress: "https://graph.microsoft.com/v1.0",
    }),
};

// ---- GitHub

/** The parts of the path, or null for another server. */
const pathOn = (value: string, server: string): string[] | null => {
  const url = urlOf(value);
  return url?.protocol === "https:" &&
    [server, `www.${server}`].includes(url.host)
    ? url.pathname.split("/").filter(Boolean)
    : null;
};
const PATH_PART = /^[\w.-]+$/;
const withoutGit = (part = "") => part.replace(/\.git$/, "");

const readRepository = (value: string): Read => {
  const parts = pathOn(value, "github.com");
  if (!parts) {
    return {
      problem:
        "This isn't an address of GitHub: it begins with `https://github.com/`. Open your repository in your browser and copy the address from the top. For GitHub on your own server, click **Set it up manually** at the top of this page.",
    };
  }
  const [owner, repository] = [parts[0], withoutGit(parts[1])];
  return owner &&
    !["orgs", "settings", "users"].includes(owner) &&
    PATH_PART.test(owner) &&
    PATH_PART.test(repository)
    ? { value: `https://github.com/${owner}/${repository}` }
    : {
        problem:
          "The repository is missing. Open your **repository** in GitHub first, then copy the address.",
      };
};

const GITHUB_USES = {
  issues: "Issues and their comments",
  pulls: "Pull requests, their comments and reviews",
  both: "Both",
};
const GITHUB: SetupGuide = {
  id: "github",
  label: "GitHub",
  purpose:
    "Read, create and change issues, comment, and review pull requests. For github.com.",
  systems: ["github"],
  type: "bearer",
  manualSystem: "github-server",
  credentialName: "github",
  boxes: [
    {
      name: "repository",
      label: "The address of your repository in GitHub",
      help: "Open the repository in your browser and copy the address from the top. What is too much is left out by itself. If there are several, take one of them.",
      example: "https://github.com/example-org/example-app",
      read: readRepository,
    },
    choiceBox("use", "What will the pipelines work with?", GITHUB_USES),
    {
      name: "token",
      label: "The token",
      secret: true,
      read: secretText("token", (value) =>
        value.startsWith("github_pat_")
          ? null
          : /^gh[a-z]_/.test(value)
            ? "This is another kind of token, which may do much more than needed. Make one with the button above: it begins with `github_pat_`."
            : "This isn't the token: it begins with `github_pat_`.",
      ),
    },
  ],
  steps: ({ repository, use }) => {
    const [owner, name] = repository
      ? new URL(repository).pathname.slice(1).split("/")
      : [];
    const permissions = [
      ...(use === "pulls" ? [] : ["issues"]),
      ...(use === "issues" ? [] : ["pull_requests"]),
    ];
    const names = permissions
      .map((one) => (one === "issues" ? "**Issues**" : "**Pull requests**"))
      .join(" and ");
    const query = new URLSearchParams({
      name: "Mzinga",
      description: "Pipelines of Mzinga",
      ...(owner ? { target_name: owner } : {}),
      expires_in: "365",
      ...Object.fromEntries(permissions.map((one) => [one, "write"])),
    });
    return [
      { text: "Tell us about your GitHub.", boxes: ["repository", "use"] },
      {
        text: "Open the page for a new token, and log in. The name of the account that you are logged in with will be on everything that the pipelines write. Most of the page is filled in already.",
        link: {
          label: "Open a new token in GitHub",
          url: `https://github.com/settings/personal-access-tokens/new?${query}`,
        },
      },
      {
        text: `Check that **Resource owner** is ${owner ? `**${owner}**` : "who has the repository"}. If you can't choose it, this account isn't a member there, or the organization doesn't allow these tokens: ask an owner of it. If there is a box for a reason, write \`Pipelines of Mzinga\`. Look at **Expiration** and note the day: then you do this again.`,
      },
      {
        text: `Under **Repository access**, choose **Only select repositories**, and in the list ${name ? `**${name}**` : "your repository"}. Add others if the pipelines need them.`,
      },
      {
        text: `Under **Permissions**, there must be ${names} with **Read and write**. If something is missing, add it.`,
      },
      {
        text: "Click **Generate token**, copy the token, come back here and paste it. GitHub shows it only this once.",
        boxes: ["token"],
      },
      {
        text: "In some organizations, an owner must approve the token first. GitHub then says that it is **pending**. Wait for them, and click the button below after that.",
      },
    ];
  },
  test: "Reads from your repository. It changes nothing.",
  credential: ({ token }) =>
    known({
      hosts: ["api.github.com"],
      systemAddress: "https://api.github.com",
      token,
    }),
};

// ---- GitLab

const readGitLabProject = (value: string): Read => {
  const parts = pathOn(value, "gitlab.com");
  if (!parts) {
    return {
      problem:
        "This isn't an address of GitLab: it begins with `https://gitlab.com/`. Open your project in your browser and copy the address from the top. For GitLab on your own server, click **Set it up manually** at the top of this page.",
    };
  }
  // What comes after `/-/` is a page of the project.
  const end = parts.indexOf("-");
  const path = end < 0 ? parts : parts.slice(0, end);
  if (path.length) {
    path.push(withoutGit(path.pop()));
  }
  return path.length > 1 &&
    !["groups", "users", "dashboard", "explore"].includes(path[0]) &&
    path.every((part) => PATH_PART.test(part))
    ? { value: `https://gitlab.com/${path.join("/")}` }
    : {
        problem:
          "The project is missing. Open your **project** in GitLab first, not the group, then copy the address.",
      };
};

const GITLAB: SetupGuide = {
  id: "gitlab",
  label: "GitLab",
  purpose:
    "Issues, merge requests and their comments. With a token of a person, for gitlab.com.",
  systems: ["gitlab"],
  type: "bearer",
  manualSystem: "gitlab-server",
  credentialName: "gitlab",
  boxes: [
    {
      name: "project",
      label: "The address of your project in GitLab",
      help: "Open the project in your browser and copy the address from the top. What is too much is left out by itself. If there are several, take one of them.",
      example: "https://gitlab.com/example-group/example-project",
      read: readGitLabProject,
    },
    choiceBox("use", "What may the pipelines do?", {
      write: "Read, create and change",
      read: "Only read",
    }),
    {
      name: "token",
      label: "The token",
      secret: true,
      read: secretText("token", (value) =>
        /^gl(?!pat-)[a-z]+-/.test(value)
          ? "This is another kind of token. Make one with the button above: it begins with `glpat-`."
          : null,
      ),
    },
  ],
  steps: ({ use }) => {
    const scope = use === "read" ? "read_api" : "api";
    const query = new URLSearchParams({
      name: "Mzinga",
      description: "Pipelines of Mzinga",
      scopes: scope,
    });
    return [
      { text: "Tell us about your GitLab.", boxes: ["project", "use"] },
      {
        text: "Open the page for a new token, and log in. The token can do what this account can do in all its projects, and its name will be on everything that the pipelines write. Best is an account made for this, which is a member of your project only.",
        link: {
          label: "Open a new token in GitLab",
          url: `https://gitlab.com/-/user_settings/personal_access_tokens?${query}`,
        },
      },
      {
        text: `The name is filled in already, and under the scopes only \`${scope}\` is ticked. If you see a list of tokens instead, click **Generate token** > **Legacy token** and enter this yourself.`,
      },
      {
        text: "Under **Expiration date**, choose the last day that is possible, and note it: then you do this again.",
      },
      {
        text: "Click **Generate token**, copy the token, come back here and paste it. GitLab shows it only this once.",
        boxes: ["token"],
      },
    ];
  },
  test: "Reads from your project. It changes nothing.",
  credential: ({ token }) =>
    known({
      hosts: ["gitlab.com"],
      systemAddress: "https://gitlab.com",
      token,
    }),
};

// ---- Slack

const readSlackChannel = (value: string): Read => {
  const url = urlOf(value);
  const id = /^[A-Z0-9]+$/.test(value)
    ? value
    : url?.protocol === "https:" && /(^|\.)slack\.com$/.test(url.host)
      ? (/^\/(?:archives|client\/[A-Z0-9]+)\/([A-Z0-9]+)/.exec(
          url.pathname,
        )?.[1] ?? "")
      : "";
  return /^[CG][A-Z0-9]{6,}$/.test(id)
    ? { value: id }
    : {
        problem: /^D[A-Z0-9]{6,}$/.test(id)
          ? "This is a chat between two people. Take the link of a **channel**."
          : "This isn't the link of a channel. In Slack, right-click the name of the channel on the left, then **Copy** > **Copy link**.",
      };
};

const SLACK_USES = {
  send: "Send messages",
  read: "Read messages",
  both: "Both",
};
/** To see the channel in the test; a private one only as a member. */
const SLACK_SCOPES = ["channels:read", "groups:read"];
export const SlackScopes = (use?: string): string[] => [
  ...(use === "read" ? [] : ["chat:write"]),
  ...SLACK_SCOPES,
  ...(use === "send" ? [] : ["channels:history", "groups:history"]),
];

const slackManifest = (use?: string): string =>
  JSON.stringify({
    display_information: { name: "Mzinga" },
    features: { bot_user: { display_name: "Mzinga", always_online: false } },
    oauth_config: { scopes: { bot: SlackScopes(use) } },
    settings: {
      org_deploy_enabled: false,
      socket_mode_enabled: false,
      token_rotation_enabled: false,
    },
  });

const SLACK: SetupGuide = {
  id: "slack",
  label: "Slack",
  purpose: "Send messages to channels, and read them.",
  systems: ["slack"],
  type: "bearer",
  manualSystem: "slack",
  credentialName: "slack",
  boxes: [
    {
      name: "channel",
      label: "The link of the channel",
      help: "In Slack, right-click the name of the channel on the left, then **Copy** > **Copy link**. If there are several, take one of them.",
      example: "https://example.slack.com/archives/C0123456789",
      read: readSlackChannel,
    },
    choiceBox("use", "What will the pipelines do?", SLACK_USES),
    {
      name: "token",
      label: "The Bot User OAuth Token",
      secret: true,
      read: secretText("token", (value) =>
        value.startsWith("xoxb-")
          ? null
          : value.startsWith("xox")
            ? "This is another token. Copy the one called **Bot User OAuth Token**: it begins with `xoxb-`."
            : "This isn't the token: it begins with `xoxb-`. It is on the page **OAuth & Permissions**, not under **Basic Information**.",
      ),
    },
  ],
  steps: ({ use }) => [
    { text: "Tell us about your Slack.", boxes: ["channel", "use"] },
    {
      text: "Mzinga writes in Slack as a small app with its own name, which you make now. Everything in it is prepared. Open the page, log in, choose your workspace, click **Next** and then **Create**.",
      link: {
        label: "Open the new app in Slack",
        url: `https://api.slack.com/apps?${new URLSearchParams({
          new_app: "1",
          manifest_json: slackManifest(use),
        })}`,
      },
    },
    {
      text: "You are now on the page of the app. On the left, open **OAuth & Permissions**. Click the button that begins with **Install to**, then **Allow**. If it says **Request to install**, an administrator of Slack must approve it first: click it, and come back when they have.",
    },
    {
      text: "On the same page, there is now a **Bot User OAuth Token**. Click **Copy**, come back here and paste it.",
      boxes: ["token"],
    },
    {
      text: "In Slack, open the channel, write `/invite @Mzinga` and send it. Do this in every channel that the pipelines use.",
    },
  ],
  test: "Asks Slack about the app and the channel. It sends no message.",
  credential: ({ token }) =>
    known({
      hosts: ["slack.com"],
      systemAddress: "https://slack.com/api",
      token,
    }),
};

export const SETUP_GUIDES: SetupGuide[] = [
  JIRA,
  AZURE_DEVOPS,
  AZURE_DEVOPS_APP,
  GITHUB,
  GITLAB,
  TEAMS_SEND,
  GRAPH,
  SLACK,
];

export const SetupGuideOf = (id: unknown): SetupGuide | undefined =>
  SETUP_GUIDES.find((guide) => guide.id === id);

/** `/admin/connect-system/…`: a credential, or `new/<guide>`. */
export const CONNECT_PATH = "/connect-system";

export type ReadAnswers = {
  answers: Answers;
  problems: { box: string; message: string }[];
};

/** Clean answers, and what is wrong with the others. Empty ones are left out. */
export const ReadAnswersOf = (
  guide: SetupGuide,
  given: Record<string, unknown>,
  { complete = false } = {},
): ReadAnswers => {
  const answers: Answers = {};
  const problems: ReadAnswers["problems"] = [];
  for (const name of Object.keys(given)) {
    if (!guide.boxes.some((box) => box.name === name)) {
      problems.push({
        box: name,
        message: `Not known. Use: ${guide.boxes.map((box) => box.name).join(", ")}.`,
      });
    }
  }
  for (const box of guide.boxes) {
    const value = given[box.name];
    const text = typeof value === "string" ? value.trim() : "";
    if (value !== undefined && value !== null && typeof value !== "string") {
      problems.push({ box: box.name, message: "Use a text." });
    } else if (!text) {
      if (complete && !box.optional) {
        problems.push({ box: box.name, message: "This is still missing." });
      }
    } else {
      const read =
        text.length > 4000 ? { problem: "This is too long." } : box.read(text);
      if ("problem" in read) {
        problems.push({ box: box.name, message: read.problem });
      } else {
        answers[box.name] = read.value;
      }
    }
  }
  return { answers, problems };
};

/** The answers that may be kept and shown. */
export const WithoutSecrets = (guide: SetupGuide, answers: Answers): Answers =>
  Object.fromEntries(
    guide.boxes
      .filter(({ name, secret }) => !secret && answers[name] !== undefined)
      .map(({ name }) => [name, answers[name]]),
  );

/** Of a saved credential: only clean answers without a secret (MCP6). */
export const ValidateGuideAnswers = (
  value: unknown,
  guideId: unknown,
): true | string => {
  if (value === undefined || value === null) {
    return true;
  }
  const guide = SetupGuideOf(guideId);
  if (!guide || typeof value !== "object" || Array.isArray(value)) {
    return "Only with a guide, as an object.";
  }
  const secrets = guide.boxes.filter((box) => box.secret);
  if (secrets.some(({ name }) => name in (value as object))) {
    return "A secret can't be saved here.";
  }
  const { problems } = ReadAnswersOf(guide, value as Record<string, unknown>);
  return problems.length
    ? problems.map(({ box, message }) => `${box}: ${message}`).join(" ")
    : true;
};
