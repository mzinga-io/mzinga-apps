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
  /** From the documentation only: nobody followed it with a real account. */
  isUntried?: true;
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
export const DynamicsScope = (environment: string): string =>
  `${environment}/.default`;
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

/** For the administrator of a system without Microsoft Entra. */
const letter = (page: string, system: string, steps: string[]): string =>
  [
    "Hello,",
    "",
    `we would like to connect our Mzinga pipelines to ${system}. For this we need the following:`,
    "",
    ...steps.map((text, index) => `${index + 1}. ${text}`),
    "",
    `Please enter the result yourself on this page, if you have access to Mzinga: ${page}`,
    "If not, give me the secret, key or password with a password manager, not in an email or a chat.",
    "",
    "Thank you!",
  ].join("\n");

// ---- HubSpot

const HUBSPOT_USES: Record<string, [string, string[]]> = {
  contacts: ["Contacts and companies", ["contacts", "companies"]],
  deals: [
    "Deals, with their contacts and companies",
    ["contacts", "companies", "deals"],
  ],
  tickets: [
    "Tickets, with their contacts and companies",
    ["contacts", "companies", "tickets"],
  ],
  all: ["All of these", ["contacts", "companies", "deals", "tickets"]],
};
/** Types of records in the API of HubSpot. */
export const HubSpotTypes = (use?: string): string[] =>
  (HUBSPOT_USES[use ?? ""] ?? HUBSPOT_USES.all)[1];
/** Tickets have one scope for both. */
export const HubSpotScopes = (type: string, isWriting: boolean): string[] =>
  type === "tickets"
    ? ["tickets"]
    : [
        `crm.objects.${type}.read`,
        ...(isWriting ? [`crm.objects.${type}.write`] : []),
      ];
const hubSpotScopeList = ({ use, access }: Answers): string =>
  HubSpotTypes(use)
    .flatMap((type) => HubSpotScopes(type, access !== "read"))
    .map((scope) => `\`${scope}\``)
    .join(", ");

const HUBSPOT: SetupGuide = {
  id: "hubspot",
  label: "HubSpot",
  purpose:
    "Read, create and change contacts, companies, deals and tickets. You need the rights of a super admin, or access to the developer tools.",
  systems: ["hubspot"],
  type: "bearer",
  manualSystem: "hubspot",
  credentialName: "hubspot",
  isUntried: true,
  boxes: [
    choiceBox(
      "use",
      "What will the pipelines work with?",
      Object.fromEntries(
        Object.entries(HUBSPOT_USES).map(([use, [label]]) => [use, label]),
      ),
    ),
    choiceBox("access", "What may the pipelines do?", {
      write: "Read, create and change",
      read: "Only read",
    }),
    {
      name: "token",
      label: "The service key",
      secret: true,
      read: secretText("key", (value) =>
        /[*•…]/.test(value)
          ? "This key is partly hidden. Click **Show** in HubSpot first, then **Copy**."
          : GUID.test(value)
            ? "This is an old API key, which HubSpot doesn't take any more. Make a service key as described above."
            : null,
      ),
    },
  ],
  steps: (answers) => [
    { text: "Tell us about your HubSpot.", boxes: ["use", "access"] },
    {
      text: "Open HubSpot and log in. With several accounts, check at the top right that it is the right one. Open **Development**, then on the left **Keys** > **Service keys**. If you don't see it, you need an administrator: there is a text for them at the top of this page.",
      link: { label: "Open HubSpot", url: "https://app.hubspot.com/" },
    },
    {
      text: "Click **Create service key** at the top right. Enter a name, such as `Mzinga`.",
    },
    {
      text: `Click **Add new scope**. Search for each of these, tick it, and click **Update** at the end: ${hubSpotScopeList(answers)}. You can add others later: the key stays the same.`,
    },
    {
      text: "Click **Create** at the top right and confirm.",
    },
    {
      text: "Click the name of the key in the list, then **Show** and **Copy**. Come back here and paste it. If somebody rotates the key in HubSpot later, do this step again with the new one.",
      boxes: ["token"],
    },
  ],
  adminText: (answers, page) =>
    letter(page, "HubSpot", [
      "In HubSpot, open Development > Keys > Service keys and click Create service key. Name: Mzinga.",
      `Add these scopes: ${hubSpotScopeList(answers).replace(/`/g, "")}.`,
      "Create it, click its name, then Show and Copy.",
    ]),
  test: "Reads one record of each kind from HubSpot. It changes nothing.",
  credential: ({ token }) =>
    known({
      hosts: ["api.hubapi.com"],
      systemAddress: "https://api.hubapi.com",
      token,
    }),
};

// ---- Salesforce

const readSalesforce = (value: string): Read => {
  const host = (
    urlOf(/^[a-z0-9-]+$/i.test(value) ? `${value}.my.salesforce.com` : value)
      ?.hostname ?? ""
  )
    // What people see in the browser; the API is on My Domain.
    .replace(/\.lightning\.force\.com$/, ".my.salesforce.com")
    .replace(/\.my\.salesforce-setup\.com$/, ".my.salesforce.com");
  return /^[a-z0-9-]+(\.[a-z0-9-]+)?\.my\.salesforce\.com$/.test(host)
    ? { value: `https://${host}` }
    : {
        problem: /^(login|test)\.salesforce\.com$/.test(host)
          ? "This is the page to log in, the same for everybody. Log in first, then copy the address from the top."
          : "This isn't an address of Salesforce: it ends in `.my.salesforce.com` or `.lightning.force.com`. Open Salesforce in your browser and copy the address from the top.",
      };
};

const SALESFORCE: SetupGuide = {
  id: "salesforce",
  label: "Salesforce",
  purpose:
    "Read, create and change records of any object, such as accounts and contacts. You need an administrator of Salesforce.",
  systems: ["salesforce"],
  type: "oauth2",
  manualSystem: "salesforce",
  credentialName: "salesforce",
  isUntried: true,
  boxes: [
    {
      name: "site",
      label: "What address do you open Salesforce at?",
      help: "Log in, then copy it from the top of your browser. What is too much is left out by itself.",
      example: "https://example.my.salesforce.com",
      read: readSalesforce,
    },
    {
      name: "client",
      label: "The consumer key",
      read: (value) =>
        /^[\w.=+/-]{20,}$/.test(value)
          ? { value }
          : {
              problem:
                "This isn't the consumer key: it is long, with letters and digits, without a space. Copy all of it.",
            },
    },
    {
      name: "secret",
      label: "The consumer secret",
      secret: true,
      read: secretText("consumer secret"),
    },
  ],
  steps: ({ site }) => [
    { text: "Tell us about your Salesforce.", boxes: ["site"] },
    {
      text: "Open Salesforce and log in as an administrator. Click the gear at the top right, then **Setup**. If you can't, there is a text for your administrator at the top of this page.",
      link: {
        label: "Open Salesforce",
        url: site ?? "https://login.salesforce.com/",
      },
    },
    {
      text: "Decide which user the pipelines work as. They can see and change what this user can, and its name will be on everything that they write. Best is a user made for this. It needs the permission **API Enabled**.",
    },
    {
      text: "In the box **Quick Find** on the left, search for `External Client App Manager` and open it. Click **New External Client App**. Enter a name, such as `Mzinga`, and your email address.",
    },
    {
      text: "Open **API (Enable OAuth Settings)** and tick **Enable OAuth**. Salesforce wants a **Callback URL**, but it isn't used: enter `https://localhost`. Under the scopes, choose **Manage user data via APIs (api)** and move it to the right.",
    },
    {
      text: "Further down, tick **Enable Client Credentials Flow** and confirm. Click **Create**.",
    },
    {
      text: "On the page of the app, open **Policies** and click **Edit**. Under **OAuth Flows**, tick **Enable Client Credentials Flow** here too, and enter the user from before under **Run As**. Click **Save**. Without this, nothing works.",
    },
    {
      text: "Open **Settings** > **OAuth Settings** and click **Consumer Key and Secret**. Salesforce may send a code to your mailbox first. Copy both:",
      boxes: ["client", "secret"],
    },
    {
      text: "A new app can take ten minutes until it works. If the test refuses it, wait and try again.",
    },
  ],
  adminText: (_answers, page) =>
    letter(page, "Salesforce", [
      "Choose the user that the pipelines work as, best one made for this, with the permission API Enabled and access to the objects we need.",
      "In Setup, open External Client App Manager > New External Client App. Name: Mzinga. Enable OAuth, with the callback URL https://localhost (not used) and the scope Manage user data via APIs (api).",
      "Tick Enable Client Credentials Flow and create the app.",
      "In the policies of the app, enable the client credentials flow too and enter the user under Run As.",
      "Copy the consumer key and the consumer secret from Settings > OAuth Settings.",
    ]),
  test: "Signs in to Salesforce and reads the ID of one user. It changes nothing.",
  credential: ({ site, client, secret }) =>
    known({
      hosts: site && [new URL(site).hostname],
      systemAddress: site,
      tokenUrl: site && `${site}/services/oauth2/token`,
      clientId: client,
      clientSecret: secret,
      clientAuthentication: "body",
    }),
};

// ---- Dynamics 365

const readEnvironment = (value: string): Read => {
  const host = (urlOf(value)?.hostname ?? "").replace(".api.crm", ".crm");
  return /^[a-z0-9-]+\.crm\d*\.dynamics\.com$/.test(host)
    ? { value: `https://${host}` }
    : {
        problem:
          "This isn't the address of an environment: it looks like `https://example.crm4.dynamics.com`. Open your app of Dynamics in your browser and copy the address from the top. For the clouds of governments and of China, click **Set it up manually** at the top of this page.",
      };
};

const DYNAMICS: SetupGuide = {
  id: "dynamics",
  label: "Dynamics 365",
  purpose:
    "Read, create and change rows of any table in Dataverse, such as accounts and contacts. Not for Business Central, or Finance and Operations. You need an administrator.",
  systems: ["dynamics"],
  type: "oauth2",
  manualSystem: "dynamics",
  credentialName: "dynamics",
  isUntried: true,
  boxes: [
    {
      name: "environment",
      label: "What address do you open Dynamics 365 at?",
      help: "Copy it from the top of your browser. What is too much is left out by itself.",
      example: "https://example.crm4.dynamics.com",
      read: readEnvironment,
    },
    {
      name: "table",
      label: "One table that the pipelines use, to test with",
      help: "Its name for the API, a plural in small letters: `accounts`, `contacts` or `opportunities`. When you leave it empty, the test only signs in.",
      example: "accounts",
      optional: true,
      read: (value) =>
        /^[a-z][a-z0-9_]{0,127}$/.test(value)
          ? { value }
          : {
              problem:
                "Use the name for the API: a plural in small letters, without spaces, such as `accounts`.",
            },
    },
    ...ENTRA_BOXES,
  ],
  steps: ({ environment }) => [
    {
      text: "Tell us about your Dynamics 365.",
      boxes: ["environment", "table"],
    },
    ...ENTRA_STEPS,
    {
      text: `Now the application needs a user in Dynamics. An administrator opens the Power Platform admin center, then **Manage** > **Environments**, and clicks the environment${environment ? ` with the address \`${new URL(environment).hostname}\`` : ""}. There, click **Settings** > **Users + permissions** > **Application users**.`,
      link: {
        label: "Open the Power Platform admin center",
        url: "https://admin.powerplatform.microsoft.com/",
      },
    },
    {
      text: "Click **New app user** > **Add an app**, choose the application by its name and click **Add**. Choose the **Business unit**; mostly there is only one.",
    },
    {
      text: "Click the pencil next to **Security roles** and choose a role that may read and change what the pipelines need, and no more. Click **Save**, then **Create**. Without a role, nothing works.",
    },
  ],
  adminText: ({ environment }, page) =>
    adminText(page, [
      `In the Power Platform admin center, open Manage > Environments and our environment${environment ? ` (${environment})` : ""}, then Settings > Users + permissions > Application users > New app user. Add the application and choose the business unit.`,
      "Give it a security role that may read and change the tables we need, and no more.",
    ]),
  test: "Signs in to Dynamics. With a table, it also reads one row. It changes nothing.",
  credential: (answers) => {
    const { environment } = answers;
    return known({
      ...entraCredential(answers, "", ""),
      hosts: environment && [new URL(environment).hostname],
      scope: environment && DynamicsScope(environment),
      systemAddress: environment,
    });
  },
};

// ---- ServiceNow

const readInstance = (value: string): Read => {
  const host =
    urlOf(/^[a-z0-9-]+$/i.test(value) ? `${value}.service-now.com` : value)
      ?.hostname ?? "";
  return /^[a-z0-9-]+\.service-now\.com$/.test(host) &&
    !/^(www|support|signon|developer|docs)\./.test(host)
    ? { value: `https://${host}` }
    : {
        problem:
          "This isn't an address of ServiceNow: it ends in `.service-now.com`. Open your ServiceNow in your browser and copy the address from the top. If your company has an address of its own for it, click **Set it up manually** at the top of this page.",
      };
};

const SERVICENOW_BOXES: SetupBox[] = [
  {
    name: "instance",
    label: "What address do you open ServiceNow at?",
    help: "Copy it from the top of your browser. Everything after `.service-now.com` is left out by itself.",
    example: "https://example.service-now.com",
    read: readInstance,
  },
  {
    name: "table",
    label: "One table that the pipelines use, to test with",
    help: "Its name for the API, such as `incident`, `change_request` or `cmdb_ci`. When you leave it empty, we take `incident`.",
    example: "incident",
    optional: true,
    read: (value) =>
      /^[a-z][a-z0-9_]{0,79}$/.test(value)
        ? { value }
        : {
            problem:
              "Use the name for the API: small letters without spaces, such as `incident`.",
          },
  },
];

const SERVICENOW_USER_STEPS = (instance?: string): SetupStep[] => [
  {
    text: "Tell us about your ServiceNow.",
    boxes: ["instance", "table"],
  },
  {
    text: "The pipelines need a user of their own. Its name will be on everything that they write. An administrator opens **User Administration** > **Users** and clicks **New**. If you can't, there is a text for them at the top of this page.",
    link: {
      label: "Open the users of ServiceNow",
      url: instance
        ? `${instance}/sys_user_list.do`
        : "https://www.servicenow.com/",
    },
  },
  {
    text: "Enter a **User ID**, such as `mzinga.integration`, a **First name** and a **Last name**. Tick **Web service access only**, so that nobody can log in with it in a browser. Click **Submit**.",
  },
  {
    text: "Open the user again. Under **Roles**, click **Edit** and add what the pipelines need, and no more: for incidents, `itil`.",
  },
];
const SERVICENOW_USER_TEXT = [
  "Under User Administration > Users, create a user: User ID mzinga.integration, with a first and a last name, and Web service access only.",
  "Give it the roles that the pipelines need, and no more: for incidents, itil.",
];

const SERVICENOW: SetupGuide = {
  id: "servicenow",
  label: "ServiceNow",
  purpose:
    "Incidents, changes and records of any other table. With a user and its password. You need an administrator of ServiceNow.",
  systems: ["serviceNow"],
  type: "basic",
  manualSystem: "servicenow-user",
  credentialName: "servicenow",
  isUntried: true,
  boxes: [
    ...SERVICENOW_BOXES,
    {
      name: "account",
      label: "The User ID",
      example: "mzinga.integration",
      read: (value) =>
        /^[^\s:]{1,100}$/.test(value)
          ? { value }
          : { problem: "Enter the **User ID**, without a space or a colon." },
    },
    {
      name: "password",
      label: "The password",
      secret: true,
      // The rules for a password are those of ServiceNow.
      read: (value) =>
        /\p{Cc}/u.test(value)
          ? { problem: "There is a line break in it. Copy only the password." }
          : { value },
    },
  ],
  steps: ({ instance }) => [
    ...SERVICENOW_USER_STEPS(instance),
    {
      text: "Click **Set Password** at the top, then **Generate**, copy the password and click **Save Password**. If **Password needs reset** is ticked on the page of the user, take the tick away and click **Update**: a pipeline can't choose a new password.",
    },
    {
      text: "Come back here and enter both:",
      boxes: ["account", "password"],
    },
  ],
  adminText: (_answers, page) =>
    letter(page, "ServiceNow", [
      ...SERVICENOW_USER_TEXT,
      "Set a password. Password needs reset must not be ticked.",
    ]),
  test: "Reads one record from the table. It changes nothing.",
  credential: ({ instance, account, password }) =>
    known({
      hosts: instance && [new URL(instance).hostname],
      systemAddress: instance,
      username: account,
      password,
    }),
};

const SERVICENOW_APP: SetupGuide = {
  id: "servicenow-app",
  label: "ServiceNow, with an application",
  purpose:
    "The same, with OAuth instead of a password. For companies that don't allow passwords for this. From the release Washington DC on. You need an administrator of ServiceNow.",
  systems: ["serviceNow"],
  type: "oauth2",
  manualSystem: "servicenow",
  credentialName: "servicenow-app",
  isUntried: true,
  boxes: [
    ...SERVICENOW_BOXES,
    {
      name: "client",
      label: "The Client ID",
      read: (value) =>
        /^[\w.-]{8,}$/.test(value)
          ? { value }
          : {
              problem:
                "This isn't the Client ID: it has only letters and digits. Copy all of it.",
            },
    },
    {
      name: "secret",
      label: "The Client Secret",
      secret: true,
      read: secretText("secret"),
    },
  ],
  steps: ({ instance }) => [
    ...SERVICENOW_USER_STEPS(instance),
    {
      text: "ServiceNow must allow this way to sign in. Enter `sys_properties.list` in the search of the menu and press Enter. Look for `glide.oauth.inbound.client.credential.grant_type.enabled`. If it isn't there, click **New** and make it with this name, the type **true | false** and the value `true`.",
    },
    {
      text: "Open **System OAuth** > **Application Registry**, click **New** and choose **Create an OAuth API endpoint for external clients**. In newer releases, open **Machine Identity Console** > **Inbound Integrations** instead, click **New Integration** and choose **OAuth - Client credentials grant**.",
    },
    {
      text: "Enter a name, such as `Mzinga`. As **Default Grant type**, choose **Client Credentials**, and as **OAuth Application User** the user from before. If you don't see this field, add it to the form with **Configure** > **Form Layout**. Leave **Client Secret** empty: ServiceNow makes one. Save.",
    },
    {
      text: "Open the entry again. Copy both; the lock shows the secret:",
      boxes: ["client", "secret"],
    },
  ],
  adminText: (_answers, page) =>
    letter(page, "ServiceNow", [
      ...SERVICENOW_USER_TEXT,
      "Set the system property glide.oauth.inbound.client.credential.grant_type.enabled to true. Create it if it isn't there.",
      "In System OAuth > Application Registry, create an OAuth API endpoint for external clients, or in newer releases an inbound integration in the Machine Identity Console. Name: Mzinga, grant type: Client Credentials, OAuth Application User: the user from before.",
      "Copy its Client ID and Client Secret.",
    ]),
  test: "Signs in to ServiceNow and reads one record from the table. It changes nothing.",
  credential: ({ instance, client, secret }) =>
    known({
      hosts: instance && [new URL(instance).hostname],
      systemAddress: instance,
      tokenUrl: instance && `${instance}/oauth_token.do`,
      clientId: client,
      clientSecret: secret,
      clientAuthentication: "body",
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
  HUBSPOT,
  SALESFORCE,
  DYNAMICS,
  SERVICENOW,
  SERVICENOW_APP,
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
