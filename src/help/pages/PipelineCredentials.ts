import { CONNECTORS } from "../../pipelines/connectors";
import type { HelpContent, HelpPart } from "../HelpHtml";

/**
 * How to sign in to each system. The unit tests check every sample against the
 * rules of the form, and that each work tool has its part here.
 */
type Sample = Record<string, unknown> & { name: string; type: string };

/** One way to sign in to one system, for somebody who does it the first time. */
export type ToolGuide = {
  id: string;
  title: string;
  /** Work tools that use it. */
  systems: string[];
  /** In one sentence: what is used. */
  intro: string;
  /** Where to click in the other system. */
  get: string[];
  credential: Sample;
  /** What to enter; a field without a text takes the value of the sample. */
  enter: Record<string, string>;
  /** Address of the step; empty when it stays empty. */
  url?: string;
  address?: string;
  /** A step that only reads, or does no harm. */
  check: { system: string; operation: string; values: Record<string, string> };
  /** What to see when it works. */
  works: string;
  mistakes: string[];
};

const ENTRA_APP = [
  "Open the **Microsoft Entra admin center** (`entra.microsoft.com`) and go to **App registrations** > **New registration**. You may need an administrator for this.",
  "Enter a name, such as `Mzinga pipelines`, leave the rest as it is and click **Register**.",
  "On the **Overview** page, copy the **Application (client) ID** and the **Directory (tenant) ID**.",
  "Go to **Certificates & secrets** > **New client secret**, choose when it ends and click **Add**. Copy the **Value** now: it is shown only once. The **Secret ID** next to it is not what you need.",
];
const ENTRA_ENTER = {
  tokenUrl:
    "`https://login.microsoftonline.com/<tenant ID>/oauth2/v2.0/token`, with your **Directory (tenant) ID** in the place of `<tenant ID>`",
  clientId: "The **Application (client) ID**",
  clientSecret: "The **Value** of the client secret",
};
const ENTRA_TOKEN =
  "https://login.microsoftonline.com/00000000-0000-0000-0000-000000000000/oauth2/v2.0/token";
const ENTRA_ID = "00000000-0000-0000-0000-000000000000";

export const TOOL_GUIDES: ToolGuide[] = [
  {
    id: "jira",
    title: "Jira and Jira Service Management (cloud)",
    systems: ["jira", "jiraService"],
    intro:
      "You use the email address of an Atlassian account and an **API token**. The password of the account doesn't work.",
    get: [
      "Decide which account the pipelines use. Best is one made for this, such as `integration@example.com`, because its name appears on everything that the pipelines write. It needs access to the projects. For Jira Service Management, it must be an agent.",
      "Log in **as that account** at `id.atlassian.com` and open **Security** > **API tokens**.",
      "Click **Create API token**, not the one “with scopes”. Enter a name and choose when it ends, after a year at the latest.",
      "Copy the token: it is shown only once.",
    ],
    credential: {
      name: "jira",
      type: "basic",
      hosts: ["example.atlassian.net"],
      username: "integration@example.com",
      password: "[API_TOKEN]",
    },
    enter: {
      hosts:
        "Your Jira without `https://`, for example `example.atlassian.net`",
      username: "The **email address** of the account",
      password: "The **API token**, not the password",
    },
    url: "https://example.atlassian.net",
    address:
      "Your Jira with `https://` and nothing after it, for example `https://example.atlassian.net`",
    check: {
      system: "jira",
      operation: "findIssues",
      values: { jql: "updated >= -7d ORDER BY key" },
    },
    works: "The result has a list of issues in `response.body`.",
    mistakes: [
      "**`401`:** the email address isn't the one of the account that made the token, or the token has expired.",
      "**An empty list or `404`:** the account doesn't have access to the project.",
      "**A token with scopes,** or one of a service account, needs another address: `https://api.atlassian.com/ex/jira/<cloud ID>`, with `api.atlassian.com` under **Servers**. Your cloud ID is at `https://example.atlassian.net/_edge/tenant_info`.",
      "**Jira on your own server** (Data Center): choose **Jira, on your own server** under **System**, with a personal access token. To search for issues, use the step **API call**: the search of the work tool is only for Jira in the cloud.",
    ],
  },
  {
    id: "github",
    title: "GitHub",
    systems: ["github"],
    intro:
      "You use a **fine-grained personal access token**, also called PAT. GitHub's API doesn't take a user name and password.",
    get: [
      "Log in to GitHub with the account that the pipelines use. Its name appears on what they write.",
      "Click your picture at the top right, then **Settings** > **Developer settings** > **Personal access tokens** > **Fine-grained tokens** > **Generate new token**.",
      "Under **Resource owner**, choose the **organization** that has the repositories, not yourself.",
      "Under **Repository access**, choose **Only select repositories** and the ones you need.",
      "Under **Permissions**, add **Issues** for issues and comments, and **Pull requests** for pull requests and reviews. **Read-only** is enough for reading, choose **Read and write** if the pipeline changes something.",
      "Generate the token and copy it: it is shown only once. Your organization may have to approve it before it works.",
    ],
    credential: {
      name: "github",
      type: "bearer",
      hosts: ["api.github.com"],
      token: "[PERSONAL_ACCESS_TOKEN]",
    },
    enter: {
      token:
        "The token, which begins with `github_pat_`. Without the word Bearer",
    },
    check: {
      system: "github",
      operation: "listIssues",
      values: {
        owner: "example-org",
        repository: "example-app",
        state: "open",
      },
    },
    works: "The result has the open issues in `response.body`.",
    mistakes: [
      "**`404`, although the repository exists:** the token doesn't have this repository, the resource owner is wrong, or the organization hasn't approved it yet.",
      "**`403` when writing:** the permission is only **Read-only**.",
      "**`github.com` under Servers** is wrong: the API is at `api.github.com`.",
      "**GitHub Enterprise Server:** the address is `https://github.example.com/api/v3`, in the step or in the credential under **Address of the system**, and **Servers** has `github.example.com`.",
    ],
  },
  {
    id: "gitlab",
    title: "GitLab",
    systems: ["gitlab"],
    intro:
      "You use an **access token** of a project or a group. It keeps working when a person leaves, unlike a personal one.",
    get: [
      "Open the project in GitLab, or the group if the pipelines need several projects. You must be **Maintainer** of the project or **Owner** of the group.",
      "Go to **Settings** > **Access tokens** > **Add new token**.",
      "Enter a name and an end date. As the role, choose **Reporter** for reading and **Developer** for writing.",
      "As the scope, choose `read_api` for reading, or `api` for writing.",
      "Create the token and copy it: it is shown only once.",
    ],
    credential: {
      name: "gitlab",
      type: "bearer",
      hosts: ["gitlab.com"],
      token: "[ACCESS_TOKEN]",
    },
    enter: {
      hosts:
        "`gitlab.com`, or your own server without `https://`, for example `gitlab.example.com`",
      token: "The token, which usually begins with `glpat-`",
    },
    address:
      "Leave it empty for gitlab.com. Your own server: `https://gitlab.example.com`, here or in the credential under **Address of the system**",
    check: {
      system: "gitlab",
      operation: "listIssues",
      values: { project: "example-group/example-project", state: "opened" },
    },
    works: "The result has the open issues in `response.body`.",
    mistakes: [
      "**`404`:** the token belongs to another project, or the path of the project is wrong. Copy it from the address in the browser.",
      "**`403` when writing:** the scope is `read_api`, or the role is too low.",
      "**No Access tokens in the settings:** your plan or administrator doesn't allow them for projects. Use a personal access token of an account made for this.",
    ],
  },
  {
    id: "azuredevops",
    title: "Azure DevOps with a personal access token",
    systems: ["azureDevOps"],
    intro:
      "You use a **personal access token** (PAT) in the place of a **password**. This surprises many people: a PAT isn't a Bearer token here.",
    get: [
      "Log in at `https://dev.azure.com/<your organization>` with the account that the pipelines use.",
      "Click the icon **User settings** next to your picture at the top right, then **Personal access tokens** > **New Token**.",
      "Under **Organization**, choose the one you need, never **All accessible organizations**: Microsoft is ending these tokens.",
      "Choose when it ends, and note the day.",
      "Under **Scopes**, choose **Custom defined**. For work items: **Work Items**, with **Read** or **Read & write**. For pull requests and comments: **Code**, with **Read** or **Read & write**. To set a status: **Code**, with **Status**.",
      "Create the token and copy it: it is shown only once.",
    ],
    credential: {
      name: "azure-devops",
      type: "basic",
      hosts: ["dev.azure.com"],
      username: "pat",
      password: "[PERSONAL_ACCESS_TOKEN]",
    },
    enter: {
      username:
        "Any word, for example `pat`. Azure DevOps doesn't look at it, but it can't be empty",
      password: "The **personal access token**",
    },
    url: "https://dev.azure.com/example-org/example-project",
    address:
      "Organization and project: `https://dev.azure.com/example-org/example-project`. A space in the name of the project is `%20`, for example `My%20Project`",
    check: {
      system: "azureDevOps",
      operation: "findWorkItems",
      values: {
        query:
          "SELECT [System.Id] FROM WorkItems WHERE [System.TeamProject] = @project AND [System.ChangedDate] >= @today - 7",
      },
    },
    works:
      "The result has the IDs of work items in `response.body.workItems`. The operation **Read work items** then gets their content.",
    mistakes: [
      "**`401`, or a page in HTML instead of data:** you chose **Bearer token** instead of **User name and password (Basic)**, or the token has expired.",
      "**`404`:** the organization or project in the address is wrong, or the project is missing.",
      "**`403`:** a scope is missing, or the account has no access to the project.",
    ],
  },
  {
    id: "azuredevops-app",
    title: "Azure DevOps with an application",
    systems: ["azureDevOps"],
    intro:
      "Without a person and without a PAT, for organizations that don't allow PATs. You use an application of Microsoft Entra.",
    get: [
      ...ENTRA_APP,
      "In Azure DevOps, an administrator opens **Organization settings** > **Users** > **Add users**, enters the **name of the application**, gives it the access level **Basic** and adds it to the project.",
    ],
    credential: {
      name: "azure-devops-app",
      type: "oauth2",
      hosts: ["dev.azure.com"],
      tokenUrl: ENTRA_TOKEN,
      clientId: ENTRA_ID,
      clientSecret: "[CLIENT_SECRET]",
      scope: "499b84ac-1321-427f-aa17-267ca6975798/.default",
      clientAuthentication: "body",
    },
    enter: {
      ...ENTRA_ENTER,
      scope:
        "Exactly `499b84ac-1321-427f-aa17-267ca6975798/.default`. It is the ID of Azure DevOps, the same for everybody",
    },
    url: "https://dev.azure.com/example-org/example-project",
    address:
      "Organization and project: `https://dev.azure.com/example-org/example-project`",
    check: {
      system: "azureDevOps",
      operation: "findWorkItems",
      values: {
        query:
          "SELECT [System.Id] FROM WorkItems WHERE [System.TeamProject] = @project",
      },
    },
    works: "The result has the IDs of work items in `response.body.workItems`.",
    mistakes: [
      "**`401` or `403`:** the application isn't a user of the organization yet, or not a member of the project.",
      "**`AADSTS7000215`:** you entered the **Secret ID** instead of the **Value**.",
      "The organization must be connected to the same Microsoft Entra as the application.",
    ],
  },
  {
    id: "slack",
    title: "Slack",
    systems: ["slack"],
    intro: "You create a small Slack app and use its **bot token**.",
    get: [
      "Open `https://api.slack.com/apps` and click **Create New App** > **From scratch**. Enter a name, which people will see in the channel, and choose your workspace.",
      "Open **OAuth & Permissions** and go to **Bot Token Scopes**. Add `chat:write` to send messages. To read public channels, add `channels:read` and `channels:history`, for private ones `groups:read` and `groups:history`.",
      "At the top of the same page, click **Install to Workspace** and allow it. An administrator of Slack may have to approve it.",
      "Copy the **Bot User OAuth Token**.",
      "In Slack, open each channel that the pipelines use and write `/invite @name-of-the-app`.",
    ],
    credential: {
      name: "slack",
      type: "bearer",
      hosts: ["slack.com"],
      token: "[BOT_TOKEN]",
    },
    enter: { token: "The bot token, which begins with `xoxb-`" },
    check: {
      system: "slack",
      operation: "sendMessage",
      values: { channel: "C0123456789", text: "A test from Mzinga" },
    },
    works:
      "The message is in the channel. The **ID of a channel** is at the end of its details in Slack: click the name of the channel.",
    mistakes: [
      "**`not_in_channel`:** invite the app, see the last step.",
      "**`missing_scope`:** add the scope, then **install the app again**. The token gets the new scope only then.",
      "**`channel_not_found`:** use the ID of the channel, not its name.",
    ],
  },
  {
    id: "teams-send",
    title: "Microsoft Teams: send to a channel",
    systems: ["teamsSend"],
    intro:
      "You create a workflow in the channel. Its address has a secret part, `sig`, which goes into the credential.",
    get: [
      "In Teams, click the three dots next to the channel, then **Workflows**. If it isn't there, click **Apps** and search for `Workflows`.",
      "Search for `webhook` and choose **Send webhook alerts to a channel**, not one of those from specific people or from people in an org. Check team and channel, and click **Save**.",
      "Copy the address that Teams shows at the end.",
      "**Split the address in two.** It looks like this: `https://<server>/…?api-version=…&sp=…&sv=1.0&sig=AbC123`. Everything **before** `&sig=` is the address for the step. What comes **after** `sig=` is the key.",
      "If the key has a `%` in it, replace `%2B` by `+`, `%2F` by `/` and `%3D` by `=`.",
    ],
    credential: {
      name: "teams-channel",
      type: "api-key",
      hosts: ["example.environment.api.powerplatform.com"],
      apiKey: "[SIG]",
      sendIn: "query",
      sendName: "sig",
    },
    enter: {
      hosts:
        "The server in the address: what is between `https://` and the next `/`, without a port such as `:443`",
      apiKey: "What comes after `sig=`",
      sendPrefix: "Leave it empty",
    },
    url: "https://example.environment.api.powerplatform.com/powerautomate/automations/direct/workflows/0123456789abcdef/triggers/manual/paths/invoke?api-version=1",
    address: "The address of the workflow **up to, but without** `&sig=`",
    check: {
      system: "teamsSend",
      operation: "sendMessage",
      values: { title: "Test", text: "A test from Mzinga" },
    },
    works:
      "The message is in the channel after a few seconds. Teams only confirms that the workflow has started: if nothing appears, look at the runs of the workflow.",
    mistakes: [
      "**“The part after sig= is a secret”:** you pasted the whole address into the step.",
      "**`401` or `403`:** the key isn't complete, or still has a `%` in it.",
      "**It stops one day:** the workflow belongs to a person. Add a second owner. Addresses with `logic.azure.com` ended in November 2025: copy the new one from the workflow.",
    ],
  },
  {
    id: "teams-read",
    title: "Microsoft Graph: email, Teams, SharePoint and more",
    systems: ["teamsRead"],
    intro:
      "Microsoft Graph is the one API for Microsoft 365: email in Exchange Online, Teams, SharePoint, calendars, users. You use an application of Microsoft Entra ID, and its permissions decide what the credential can do. One credential can do several of these things. The next part says which permission is for what, and how to send an email.",
    get: [
      ...ENTRA_APP,
      "Go to **API permissions** > **Add a permission** > **Microsoft Graph** > **Application permissions**, not **Delegated permissions**. Add only what your pipelines need: the table in the next part has the permissions. For the test below, which reads from Teams, add `ChannelMessage.Read.All` and `Channel.ReadBasic.All`.",
      "An administrator clicks **Grant admin consent**. Without this, nothing works.",
    ],
    credential: {
      name: "microsoft-graph",
      type: "oauth2",
      hosts: ["graph.microsoft.com"],
      tokenUrl: ENTRA_TOKEN,
      clientId: ENTRA_ID,
      clientSecret: "[CLIENT_SECRET]",
      scope: "https://graph.microsoft.com/.default",
      clientAuthentication: "body",
    },
    enter: {
      ...ENTRA_ENTER,
      scope:
        "Exactly `https://graph.microsoft.com/.default`. It means: the permissions that the application has",
    },
    check: {
      system: "teamsRead",
      operation: "listChannels",
      values: { team: "00000000-0000-0000-0000-000000000000" },
    },
    works:
      "The result has the channels in `response.body`. The **ID of the team** is in the link that **Get link to team** gives you, after `groupId=`.",
    mistakes: [
      "**`403`:** a permission is missing, is a delegated one, or the administrator hasn't granted consent.",
      "**`AADSTS7000215`:** you entered the **Secret ID** instead of the **Value**.",
      "**Sending to a channel of Teams** isn't possible this way: use the workflow above. Sending email is.",
    ],
  },
  {
    id: "salesforce",
    title: "Salesforce",
    systems: ["salesforce"],
    intro:
      "You use the **consumer key** and **consumer secret** of an app in Salesforce. An administrator of Salesforce has to create it.",
    get: [
      "In **Setup**, search for **External Client Apps** and create one. Turn on **OAuth**, and add the scope **Manage user data via APIs (api)**.",
      "Turn on **Enable Client Credentials Flow**.",
      "In the **policies** of the app, turn on the flow there too and choose the user under **Run As**. The pipelines can do what this user can: take one made for this.",
      "Copy the **consumer key** and the **consumer secret** from the OAuth settings of the app.",
      "Find your own address in **Setup** > **My Domain**, such as `example.my.salesforce.com`.",
    ],
    credential: {
      name: "salesforce",
      type: "oauth2",
      hosts: ["example.my.salesforce.com"],
      tokenUrl: "https://example.my.salesforce.com/services/oauth2/token",
      clientId: "[CONSUMER_KEY]",
      clientSecret: "[CONSUMER_SECRET]",
      clientAuthentication: "body",
    },
    enter: {
      hosts: "Your own address, for example `example.my.salesforce.com`",
      tokenUrl:
        "`https://<your own address>/services/oauth2/token`, not `login.salesforce.com`",
      clientId: "The **consumer key**",
      clientSecret: "The **consumer secret**",
      scope: "Leave it empty: Salesforce refuses one here",
    },
    url: "https://example.my.salesforce.com",
    address: "`https://` and your own address, with nothing after it",
    check: {
      system: "salesforce",
      operation: "findRecords",
      values: { query: "SELECT Id, Name FROM Account LIMIT 5" },
    },
    works: "The result has up to five accounts in `response.body`.",
    mistakes: [
      "**`invalid_grant` or “no client credentials user enabled”:** no user is chosen under **Run As**.",
      "**`invalid_client`:** key or secret is wrong. A new app can take ten minutes until it works.",
      "**A field is missing in the result:** the user under **Run As** may not see it.",
    ],
  },
  {
    id: "hubspot",
    title: "HubSpot",
    systems: ["hubspot"],
    intro:
      "You use a **service key**. The token of a private app that you already have works in the same way. Old API keys (`hapikey`) don't.",
    get: [
      "In HubSpot, open **Development** > **Keys** > **Service keys**. You need the rights of a super admin, or access to the developer tools.",
      "Click **Create service key** and give it a name.",
      "Add the scopes for the records that the pipelines use, for example `crm.objects.contacts.read` for reading contacts and `crm.objects.contacts.write` for changing them. Companies, deals and tickets have their own.",
      "Create it, click its name, then **Show** and **Copy**.",
    ],
    credential: {
      name: "hubspot",
      type: "bearer",
      hosts: ["api.hubapi.com"],
      token: "[SERVICE_KEY]",
    },
    enter: { token: "The service key" },
    check: {
      system: "hubspot",
      operation: "findRecords",
      values: { type: "contacts", query: "example" },
    },
    works: "The result has the contacts in `response.body`.",
    mistakes: [
      "**`403`:** a scope is missing. The answer names it.",
      "**`hubspot.com` under Servers** is wrong: the API is at `api.hubapi.com`.",
    ],
  },
  {
    id: "dynamics",
    title: "Dynamics 365 (Dataverse)",
    systems: ["dynamics"],
    intro:
      "You use an application of Microsoft Entra, which must also be a user in Dynamics.",
    get: [
      ...ENTRA_APP,
      "Open the **Power Platform admin center** (`admin.powerplatform.microsoft.com`), choose the environment and copy its **Environment URL**.",
      "There, go to **Settings** > **Users + permissions** > **Application users** > **New app user**. Add the application and give it a **security role** that may read or change the tables.",
    ],
    credential: {
      name: "dynamics",
      type: "oauth2",
      hosts: ["example.crm4.dynamics.com"],
      tokenUrl: ENTRA_TOKEN,
      clientId: ENTRA_ID,
      clientSecret: "[CLIENT_SECRET]",
      scope: "https://example.crm4.dynamics.com/.default",
      clientAuthentication: "body",
    },
    enter: {
      ...ENTRA_ENTER,
      hosts:
        "The environment without `https://`, for example `example.crm4.dynamics.com`",
      scope:
        "The environment with `/.default` at the end, for example `https://example.crm4.dynamics.com/.default`",
    },
    url: "https://example.crm4.dynamics.com",
    address:
      "The environment, for example `https://example.crm4.dynamics.com`, with nothing after it",
    check: {
      system: "dynamics",
      operation: "findRows",
      values: { table: "accounts", columns: "name" },
    },
    works: "The result has the accounts in `response.body`.",
    mistakes: [
      "**`403`:** the application isn't an application user of this environment, or its security role is too small.",
      "**`401`:** the scope has another environment than the address.",
      "**`404`:** tables have their plural name in the API, such as `accounts`.",
    ],
  },
  {
    id: "servicenow",
    title: "ServiceNow",
    systems: ["serviceNow"],
    intro:
      "You use a user name and password of a user made for the integration. An administrator of ServiceNow has to create it.",
    get: [
      "In ServiceNow, go to **User Administration** > **Users** > **New**. Enter a user ID, such as `mzinga.integration`, and mark it for web service access only.",
      "Set a password.",
      "Give it the roles it needs, for example `itil` for incidents.",
    ],
    credential: {
      name: "servicenow",
      type: "basic",
      hosts: ["example.service-now.com"],
      username: "mzinga.integration",
      password: "[PASSWORD]",
    },
    enter: {
      hosts:
        "Your ServiceNow without `https://`, for example `example.service-now.com`",
      username: "The **user ID**, for example `mzinga.integration`",
      password: "Its password",
    },
    url: "https://example.service-now.com",
    address: "Your ServiceNow, for example `https://example.service-now.com`",
    check: {
      system: "serviceNow",
      operation: "findRecords",
      values: {
        table: "incident",
        query:
          "active=true^sys_created_onONToday@javascript:gs.beginningOfToday()@javascript:gs.endOfToday()",
        columns: "number, short_description",
      },
    },
    works: "The result has today's incidents in `response.body`.",
    mistakes: [
      "**`401`:** the password is wrong, or the user must change it at the first login.",
      "**`403`, or an empty list:** a role is missing.",
      "**With OAuth instead of a password:** type **OAuth 2.0 client credentials**, Token URL `https://example.service-now.com/oauth_token.do`. An administrator creates the entry in the **Application Registry**, allows this grant and names a user.",
    ],
  },
];

/** For the other types: `[title, sample]`. */
export const OTHER_CREDENTIALS = {
  mzinga: {
    name: "other-mzinga",
    type: "api-key",
    hosts: ["tenant.example.com"],
    apiKey: "[API_KEY]",
    sendIn: "header",
    sendName: "Authorization",
    sendPrefix: "api-clients API-Key",
  },
  header: {
    name: "erp-key",
    type: "api-key",
    hosts: ["erp.example.com"],
    apiKey: "[API_KEY]",
    sendIn: "header",
    sendName: "X-API-Key",
  },
  query: {
    name: "maps-key",
    type: "api-key",
    hosts: ["maps.example.com"],
    apiKey: "[API_KEY]",
    sendIn: "query",
    sendName: "key",
  },
  headers: {
    name: "partner",
    type: "headers",
    hosts: ["api.example.com"],
    secretHeaders: [
      { name: "X-Client-Id", value: "[CLIENT_ID]" },
      { name: "X-Client-Secret", value: "[CLIENT_SECRET]" },
    ],
  },
  login: {
    name: "orders-api",
    type: "login",
    hosts: ["api.example.com"],
    loginUrl: "https://auth.example.com/session",
    loginFormat: "json",
    loginFields: [
      { name: "username", value: "[USERNAME]" },
      { name: "password", value: "[PASSWORD]" },
    ],
    tokenIn: "body",
    tokenPath: "data.accessToken",
    sendIn: "header",
    sendName: "Authorization",
    sendPrefix: "Bearer",
  },
  oauth2: {
    name: "example-oauth",
    type: "oauth2",
    hosts: ["api.example.com"],
    tokenUrl: "https://login.example.com/oauth2/token",
    clientId: "[CLIENT_ID]",
    clientSecret: "[CLIENT_SECRET]",
    scope: "orders.read orders.write",
    clientAuthentication: "basic",
  },
  deepl: {
    name: "deepl",
    type: "deepl",
    deeplPlan: "free",
    apiKey: "[API_KEY]",
  },
  gemini: {
    name: "our-ai",
    type: "ai",
    provider: "gemini",
    models: ["gemini-3.5-flash"],
    apiKey: "[API_KEY]",
  },
  ollama: {
    name: "own-ai",
    type: "ai",
    provider: "ollama",
    address: "http://ollama.example.com:11434",
    models: ["llama3.3"],
  },
  aws: {
    name: "aws-reports",
    type: "aws",
    accessKeyId: "EXAMPLEKEYID",
    secretAccessKey: "[SECRET_ACCESS_KEY]",
    region: "eu-west-1",
    buckets: ["example-reports"],
  },
  azureStorage: {
    name: "azure-files",
    type: "azure-storage",
    accountName: "examplefiles",
    storageAccess: "sas",
    storageKey: "[SAS_TOKEN]",
    buckets: ["incoming"],
  },
  smtp: {
    name: "mail",
    type: "smtp",
    host: "smtp.example.com",
    port: 587,
    transportStrategy: "SMTP_TLS",
    username: "mzinga@example.com",
    password: "[PASSWORD]",
    from: "mzinga@example.com",
  },
  rabbitmq: {
    name: "rabbitmq",
    type: "amqp",
    host: "rabbitmq.example.com",
    port: 5671,
    virtualHost: "/",
    tls: true,
    username: "mzinga",
    password: "[PASSWORD]",
  },
  kafka: {
    name: "kafka",
    type: "kafka",
    bootstrapServers: ["kafka.example.com:9093"],
    securityProtocol: "SASL_SSL",
    saslMechanism: "SCRAM-SHA-512",
    username: "mzinga",
    password: "[PASSWORD]",
  },
} satisfies Record<string, Sample>;

/** Names of the fields as in the form. The unit tests compare them with it. */
export const FORM_LABELS: Record<string, string> = {
  name: "Name",
  type: "Type",
  hosts: "Servers",
  username: "User name",
  password: "Password",
  token: "Token",
  apiKey: "Key",
  tokenUrl: "Token URL",
  clientId: "Client ID",
  clientSecret: "Client secret",
  scope: "Scope",
  clientAuthentication: "Client Authentication",
  sendIn: "Send In",
  sendName: "Name of the header or parameter",
  sendPrefix: "Words before the value",
};
/** Choices as the form shows them. */
export const FORM_CHOICES: Record<string, Record<string, string>> = {
  type: {
    basic: "User name and password (Basic)",
    bearer: "Bearer token",
    "api-key": "API key",
    oauth2: "OAuth 2.0 client credentials",
  },
  clientAuthentication: { body: "In the body" },
  sendIn: { query: "Query parameter" },
};

const entry = ({ credential, enter }: ToolGuide, field: string): string => {
  const value = credential[field];
  const choice = FORM_CHOICES[field]?.[String(value)];
  return (
    enter[field] ??
    (choice
      ? `Choose **${choice}**`
      : field === "name"
        ? `For example \`${value}\`. Pipelines use this name`
        : `Exactly \`${[value].flat().join(", ")}\``)
  );
};

/** The step that tries a credential, with the names of the form. */
const checkStep = ({ credential, check, works }: ToolGuide): string[] => {
  const { label, operations } = CONNECTORS[check.system];
  const { label: operation, fields } = operations[check.operation];
  const values = fields
    .filter(({ name }) => check.values[name])
    .map(({ name, label }) => `**${label}** \`${check.values[name]}\``);
  return [
    `**Try it:** make a pipeline \`Test\` with the trigger **Schedule** and the schedule \`0 0 1 1 *\`, so that it doesn't start by itself before the next 1 January. Turn on **Enabled** and add one step **Work tool**: **System** ${label}, **Operation** ${operation}, **Credential** \`${credential.name}\`, ${values.join(", ")}. Save, wait until **State in Kestra** is active, and click **Run now**. ${works} Delete the test pipeline afterwards.`,
  ];
};

const toolParts = (): HelpPart[] =>
  TOOL_GUIDES.map((guide) => ({
    id: guide.id,
    title: guide.title,
    intro: guide.intro,
    headings: {
      steps: "1. Get what you need",
      table: "2. Fill in the form in Mzinga",
      points: "3. Try it, and what can go wrong",
    },
    steps: guide.get,
    table: {
      head: ["Field", "What to enter"],
      rows: [
        ...[
          ...new Set([
            ...Object.keys(guide.credential),
            ...Object.keys(guide.enter),
          ]),
        ].map((field) => [`**${FORM_LABELS[field]}**`, entry(guide, field)]),
        [
          "**Address,** later in the step of the pipeline",
          guide.address ?? "Leave it empty",
        ],
      ],
    },
    points: [...checkStep(guide), ...guide.mistakes],
  }));

/** Follows the guide for Microsoft Graph. */
const GRAPH_USES: HelpPart = {
  id: "graph-uses",
  title: "What Microsoft Graph can do, by permission",
  intro:
    "Add these under **API permissions** of the application, as **application permissions**, and let an administrator click **Grant admin consent**. You can add more at any time: the credential in Mzinga stays the same, and the next runs can use them, sometimes after a few minutes.",
  table: {
    head: ["To do this", "Permission", "In a pipeline"],
    rows: [
      [
        "Send email from a mailbox in Exchange Online",
        "`Mail.Send`",
        "**API call**, POST to `/users/<mailbox>/sendMail`",
      ],
      [
        "Read email",
        "`Mail.Read`",
        "**API call**, GET `/users/<mailbox>/messages`",
      ],
      [
        "Read channels and messages of Teams",
        "`Channel.ReadBasic.All`, `ChannelMessage.Read.All`",
        "**Work tool**, System **Microsoft Teams: read**",
      ],
      [
        "Read and write calendars",
        "`Calendars.ReadWrite`, or `Calendars.Read` to only read",
        "**API call** to `/users/<mailbox>/events`",
      ],
      [
        "Files and lists of chosen SharePoint sites",
        "`Sites.Selected`. An administrator then gives the application access to each site",
        "**API call** to `/sites/<site ID>/…`",
      ],
      [
        "Look up users",
        "`User.Read.All`",
        "**API call**, GET `/users/<address>`",
      ],
    ],
  },
  points: [
    "**Anything else in Microsoft Graph** works the same way. The page of each request in Microsoft's documentation has a table **Permissions**: take the line **Application**.",
    "**Email opens every mailbox.** With `Mail.Send` or `Mail.Read` in Microsoft Entra ID, the application can use all mailboxes of the company. To allow only some, an administrator of Exchange uses **role based access control for applications** in Exchange Online, and **removes** the same permission in Microsoft Entra ID: otherwise it still counts for all.",
    "**To send an email,** add a step **API call** with the **URL** `https://graph.microsoft.com/v1.0/users/noreply@example.com/sendMail`, where the address is the mailbox that sends, the **Method** POST, your **Credential**, and the example below under **Variable parts**. Microsoft answers with the status `202` and no text: it has taken the email, which doesn't mean yet that it arrived.",
    "**One application for all, or one for each purpose?** With separate applications and credentials, such as `graph-mail` and `graph-sharepoint`, each pipeline can do only what it needs, and you can renew or stop one without the others.",
  ],
  examples: [
    {
      title: "Variable parts: an email with the data of the event",
      code: '{\n  "body": {\n    "message": {\n      "subject": "New: " & data.doc.title,\n      "body": { "contentType": "Text", "content": data.doc.summary },\n      "toRecipients": [{ "emailAddress": { "address": "team@example.com" } }]\n    }\n  }\n}',
    },
  ],
};

export const PIPELINE_CREDENTIALS_HELP: HelpContent = {
  id: "pipeline-credentials",
  intro:
    "A pipeline credential holds what a pipeline needs to sign in to another system: a password, a key or a token. Pipelines only name it, so no secret is ever in a pipeline. This page says which type to choose, and gives the settings for the systems that Mzinga knows.",
  related: ["pipelines", "jsonata", "api-clients", "roles"],
  parts: [
    {
      id: "words",
      title: "A few words first",
      table: {
        head: ["Word", "Meaning"],
        rows: [
          [
            "**API**",
            "The way in which programs talk to a system, instead of people with a browser",
          ],
          [
            "**API key, token**",
            "A long text that a system makes for a program, in the place of a password. It can be limited and revoked. Treat it like a password",
          ],
          [
            "**Personal access token (PAT)**",
            "A token that belongs to a person's account and can do at most what this person can",
          ],
          [
            "**Client ID and client secret**",
            "User name and password of an application. With them, Mzinga gets a new token for each run",
          ],
          [
            "**Scope, permission**",
            "What a token may be used for, for example only reading issues",
          ],
          [
            "**Server**",
            "The first part of an address: in `https://api.example.com/orders` it is `api.example.com`",
          ],
        ],
      },
    },
    {
      id: "steps",
      title: "Create a credential, step by step",
      intro:
        "For **Jira, Azure DevOps, GitHub, GitLab, Slack, Microsoft Teams, Microsoft Graph** (email, SharePoint and more), **HubSpot, Salesforce, Dynamics 365 and ServiceNow** you don't need this page: click **Connect a system step by step** above the list of credentials. It shows every click, tests the sign-in and fills in the form for you. The steps for the last four come from the documentation of the providers and weren't tried with a real account yet: if something looks different there, please tell us. On your own server, or with settings of your own, choose it under **System** in the form. For other systems:",
      steps: [
        "**Find your system** in the list of contents above and create the key or token as it says there. For another system, start with **Which type do I need?**",
        "**Click Create New,** enter a **name** such as `jira`, and choose the **type**. Neither can be changed later.",
        "**Fill in Servers:** the only servers to which the secret may be sent, such as `api.example.com`. `*.example.com` means every name below it. Write only the name, without `https://` and without a path.",
        "**Enter the secret and save.** It can't be read back, only replaced. Kestra restarts, which takes about a minute. When someone else has the secret, choose **Add the secret later**: they open the credential and enter it. Until then, no pipeline that uses it can be enabled.",
        "**Choose the credential** in a step, publication or trigger of a pipeline.",
        "**Test it** with a step that only reads, and look at the result under **Runs**.",
      ],
      points: [
        "**Several accounts in the same system?** Make one credential for each, with a name that says which it is, such as `jira-sales` and `jira-support`. **Connect a system step by step** asks for the name too. Each step of a pipeline chooses the one it uses.",
      ],
    },
    {
      id: "which",
      title: "Which type do I need?",
      intro:
        "The documentation of an API shows how to sign in, usually with a `curl` command. Compare it with this table:",
      table: {
        head: ["What the documentation says", "Type", "Settings"],
        rows: [
          [
            "`Authorization: Bearer …`, access token, personal access token",
            "**Bearer token**",
            "The token, without the word Bearer",
          ],
          [
            "`curl -u user:password`, `Authorization: Basic …`, HTTP Basic",
            "**User name and password (Basic)**",
            "Both as they are. Mzinga encodes them. Often a token takes the place of the password",
          ],
          [
            "`X-API-Key: …` or another header of its own",
            "**API key**",
            "Send in: Header. Name: `X-API-Key`. Words before the value: empty",
          ],
          [
            "`Authorization: Token …`, or another word than Bearer",
            "**API key**",
            "Name: `Authorization`. Words before the value: `Token`",
          ],
          [
            "`?key=…` or `?api_key=…` in the address",
            "**API key**",
            "Send in: Query parameter. Name: `key`. Only when there is no other way: addresses end up in logs",
          ],
          [
            "Two or more headers together",
            "**Several headers**",
            "One entry for each",
          ],
          [
            "Client ID and client secret, token URL, `grant_type=client_credentials`",
            "**OAuth 2.0 client credentials**",
            "Mzinga asks for a new token in every run",
          ],
          [
            "Send user name and password to a login address, use the token of the answer",
            "**Login request**",
            "Mzinga does both in every run",
          ],
          [
            "Log in as a person in a browser (authorization code)",
            "Not possible",
            "Look for a service account, an application or a personal access token",
          ],
        ],
      },
      points: [
        "**API key, PAT or password?** Where there is a choice, take an application or service account first, then a token with few rights and an end date. Take a person's password last: it opens everything, and breaks when it is changed or needs a second factor.",
        "**Never put a secret** in the address, the headers or the JSONata of a pipeline. Mzinga refuses `Authorization` as a fixed header for this reason.",
      ],
    },
    {
      id: "types",
      title: "What each type sends",
      table: {
        head: ["Type", "Fields", "What the server gets"],
        rows: [
          ["`basic`", "User name, password", "`Authorization: Basic …`"],
          ["`bearer`", "Token", "`Authorization: Bearer …`"],
          [
            "`api-key`",
            "Key, send in, name, words before the value",
            "The header or query parameter that you name. The default is `Authorization`",
          ],
          ["`headers`", "Name and value of each header", "All of them"],
          [
            "`oauth2`",
            "Token URL, client ID, client secret; if needed scope and audience; client authentication: **Basic** or **In the body**",
            "`Authorization: Bearer …` with the new token",
          ],
          [
            "`login`",
            "Login URL, format (JSON or form), fields to send, where the token is, how to send it on",
            "The token, in the header or parameter that you name",
          ],
        ],
      },
      points: [
        "**Client authentication:** if the token URL answers `invalid_client`, try the other choice. Microsoft and Salesforce take **In the body**.",
        '**Name of the token** for a login: the path in the answer. For `{ "data": { "accessToken": "…" } }` it is `data.accessToken`.',
      ],
      examples: [
        {
          title: "API key in a header of its own",
          code: OTHER_CREDENTIALS.header,
        },
        {
          title: "API key in the address",
          code: OTHER_CREDENTIALS.query,
        },
        { title: "Several headers", code: OTHER_CREDENTIALS.headers },
        {
          title: "OAuth 2.0 client credentials",
          code: OTHER_CREDENTIALS.oauth2,
        },
        {
          title: "User name and password for a token, then the token as Bearer",
          code: OTHER_CREDENTIALS.login,
        },
        {
          title: "Another Mzinga, with the key of an API client",
          code: OTHER_CREDENTIALS.mzinga,
        },
      ],
    },
    {
      id: "tools",
      title: "The systems that Mzinga knows",
      intro:
        "Each of these has its own instructions below, step by step. Most of them use one of the general types: it matters which one you choose.",
      table: {
        head: ["System", "Type to choose", "What goes into it"],
        rows: TOOL_GUIDES.map(({ title, credential, intro }) => [
          `**${title}**`,
          FORM_CHOICES.type[credential.type],
          intro,
        ]),
      },
    },
    ...toolParts().flatMap((part) =>
      part.id === "teams-read" ? [part, GRAPH_USES] : [part],
    ),
    {
      id: "ai",
      title: "DeepL and AI providers",
      table: {
        head: ["Provider", "Settings"],
        rows: [
          [
            "DeepL",
            "Type **DeepL**. **Account:** Free when the key ends in `:fx`, otherwise Pro. A key works with only one of them",
          ],
          [
            "OpenAI, Google Gemini, Anthropic, Mistral",
            "Type **AI provider**, the key and the names of the **models** that pipelines may use. The key for Gemini comes from Google AI Studio",
          ],
          [
            "Azure OpenAI",
            "Also the **address** of the resource. The models are the names of your **deployments**",
          ],
          [
            "Ollama, or a server with an API like OpenAI's",
            "The address, and a key only if the server asks for one. Only administrators can set this address",
          ],
          [
            "Amazon Bedrock",
            "Type **Amazon Web Services** with region and models",
          ],
          ["Google Vertex AI", "Type **Google Cloud** with region and models"],
        ],
      },
      points: [
        "The **first model** is used when a step names none.",
        "Set a limit for the cost at the provider.",
      ],
      examples: [
        { title: "DeepL", code: OTHER_CREDENTIALS.deepl },
        { title: "Google Gemini", code: OTHER_CREDENTIALS.gemini },
        { title: "Ollama on your own server", code: OTHER_CREDENTIALS.ollama },
      ],
    },
    {
      id: "clouds",
      title: "Cloud storage and data lakes",
      table: {
        head: ["Type", "What you need"],
        rows: [
          [
            "Amazon Web Services",
            "Access key ID and secret access key of an IAM user, and the region. For Athena also a folder for the results, such as `s3://example-results/athena/`",
          ],
          [
            "Google Cloud",
            "The whole JSON key file of a **service account**. Project and account are read from it",
          ],
          [
            "Azure Blob Storage",
            "The name of the storage account, with a **SAS token** or the account key. A SAS token can be limited to one container and a time",
          ],
          [
            "Alibaba Cloud",
            "Access key ID and secret access key of a RAM user, and the region",
          ],
          [
            "Databricks",
            "Server and HTTP path of a SQL warehouse, both in its **Connection details**, and an access token",
          ],
          [
            "Microsoft Fabric",
            "Tenant ID, client ID and secret of an Entra application, the first part of the SQL connection string, and the ID of the warehouse",
          ],
          ["Trino", "Server, port and user name; a password only with TLS"],
        ],
      },
      points: [
        "**Buckets** and **datasets** are the only ones that pipelines may use. Give the account in the cloud the same limits.",
        "**Pipelines may:** a data lake is read-only until you choose **Read and change**.",
      ],
      examples: [
        { title: "Amazon S3", code: OTHER_CREDENTIALS.aws },
        {
          title: "Azure Blob Storage with a SAS token",
          code: OTHER_CREDENTIALS.azureStorage,
        },
      ],
    },
    {
      id: "messages",
      title: "Mail, RabbitMQ and Kafka",
      points: [
        "**Mail server:** port 587 with **STARTTLS** is usual, port 465 with **TLS** is the other choice. **From** must be an address that the account may use.",
        "**Gmail** needs an app password, not the password of the account. **Microsoft 365** is turning off sending with a password: ask your administrator, or use another mail service.",
        "**RabbitMQ:** port 5671 with TLS, 5672 without. The virtual host is `/` if nobody told you another one.",
        "**Kafka:** each server with its port. The administrator of Kafka knows the security protocol and the SASL mechanism.",
        "**Servers inside your network** can only be set by an administrator.",
      ],
      examples: [
        { title: "Mail server", code: OTHER_CREDENTIALS.smtp },
        { title: "RabbitMQ", code: OTHER_CREDENTIALS.rabbitmq },
        { title: "Kafka", code: OTHER_CREDENTIALS.kafka },
      ],
    },
    {
      id: "change",
      title: "Change, renew, delete",
      points: [
        "**Renew a secret:** open the credential, enter the new value and save. Every pipeline that names it uses the new one. A field that you leave empty keeps its value.",
        "**Before it expires:** many tokens end after some months. Put the day in the description, and let failed runs send you an email.",
        "**A new server or address** needs the secret again. This way nobody can send a stored secret to a server of their own.",
        "**Delete:** only when no pipeline uses it. Then revoke the key in the other system too.",
        "**Who can use it:** administrators and `pipelines-admin` all of them, people with a role that **Can define pipelines** only their own.",
      ],
    },
    {
      id: "problems",
      title: "Problems",
      table: {
        head: ["What you see", "Reason and remedy"],
        rows: [
          [
            "“… may not be sent to this server”",
            "The server of the step isn't under **Servers**. Compare them letter by letter",
          ],
          [
            "“… is a credential of type …: it can't be used here”",
            "For example a Kafka connection in an API call. Choose another credential",
          ],
          [
            "“There is no credential … that you can use”",
            "The name is wrong, or it belongs to somebody else",
          ],
          [
            "`401`",
            "The secret is wrong or expired, or the type is wrong: a token as Bearer where Basic is needed, or the other way round",
          ],
          [
            "`403`",
            "Signing in worked, but the account may not do this. Look at the scopes of the token and the rights of the account",
          ],
          [
            "`404`, although the record is there",
            "Many systems, such as GitHub and Jira, say this when the account may not see it",
          ],
          [
            "`invalid_client`, `invalid_scope` or `AADSTS…`",
            "The token URL refused the sign-in: check tenant, client ID, secret, scope and client authentication",
          ],
          [
            "Secrets can't be saved (`501`)",
            "Kestra wasn't installed with the Helm chart of Mzinga. Ask the person who runs it",
          ],
        ],
      },
    },
  ],
};
