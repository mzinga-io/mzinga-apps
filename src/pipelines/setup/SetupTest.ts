import { CheckUrlPolicy } from "../../events/subscriptions/SubscriptionModel";
import {
  AZURE_DEVOPS_SCOPE,
  DynamicsScope,
  EntraTokenUrl,
  GRAPH_SCOPE,
  HubSpotScopes,
  HubSpotTypes,
  SlackScopes,
  SplitWorkflow,
} from "./SetupGuides";
import type { Answers } from "./SetupGuides";

/**
 * Tries the answers of a guide before they are saved, with a request that does
 * no harm. The servers are fixed by the guides, so nobody can point it at an
 * internal one. What the system answered is never passed on, only what it
 * means. Server only.
 */
export type TestResult =
  | { ok: true; message: string }
  | {
      ok: false;
      message: string;
      /** The box to look at. */
      box?: string;
    };

const TIMEOUT_MS = 15_000;
const MAX_BYTES = 1_000_000;

export const SetupTestDeps: { fetch: typeof fetch } = {
  fetch: (url, init) => fetch(url, init),
};

type Answer = { status: number; json: any; headers: Headers };
type Request = {
  method?: string;
  authorization?: string;
  json?: unknown;
  form?: Record<string, string>;
};

class NotReached extends Error {}

const readLimited = async (response: Response): Promise<string> => {
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = response.body?.getReader();
  while (reader) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > MAX_BYTES) {
      await reader.cancel().catch(() => undefined);
      break;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
};

const ask = async (
  url: string,
  { method = "GET", authorization, json, form }: Request = {},
): Promise<Answer> => {
  const { host } = new URL(url);
  const refused = CheckUrlPolicy(url, process.env);
  if (refused) {
    throw new NotReached(
      `This installation doesn't allow requests to \`${host}\`. An administrator of Mzinga can add it to HOOKS_ALLOWED_URL_PATTERNS.`,
    );
  }
  let response: Response;
  let text: string;
  try {
    response = await SetupTestDeps.fetch(url, {
      method,
      headers: {
        Accept: "application/json",
        // GitHub refuses requests without one.
        "User-Agent": "mzinga",
        ...(authorization ? { Authorization: authorization } : {}),
        ...(json !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      body: form
        ? new URLSearchParams(form)
        : json !== undefined
          ? JSON.stringify(json)
          : undefined,
      // A page to log in isn't an answer, and the secret goes nowhere else.
      redirect: "manual",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    text = await readLimited(response);
  } catch {
    // The error isn't repeated: it could name the address with its key.
    throw new NotReached(
      `Mzinga can't reach \`${host}\`. Check the address. If it is right, wait a moment and try again.`,
    );
  }
  let body: any;
  try {
    body = JSON.parse(text);
  } catch {
    body = undefined;
  }
  return { status: response.status, json: body, headers: response.headers };
};

const basic = (user: string, password: string) =>
  `Basic ${Buffer.from(`${user}:${password}`).toString("base64")}`;

const tooMany = (system: string): TestResult => ({
  ok: false,
  message: `${system} gets too many requests at the moment. Your answers may be right: wait some minutes and try again.`,
});

const unexpected = (system: string, status: number): TestResult =>
  status === 429
    ? tooMany(system)
    : {
        ok: false,
        message: `${system} gave an answer that we didn't expect (${status}). Try again in a few minutes.`,
      };

const isElsewhere = (status: number) => status >= 300 && status < 400;

/** Names from the other system are shown, so only plain ones. */
const plain = (value: unknown): string =>
  String(value ?? "")
    .replace(/[^\p{L}\p{N} .,@_'()-]/gu, "")
    .slice(0, 80)
    .trim();

const testJira = async ({
  site,
  account,
  token,
}: Answers): Promise<TestResult> => {
  const { status, json } = await ask(`${site}/rest/api/2/myself`, {
    authorization: basic(account, token),
  });
  if (status === 200 && json?.accountId) {
    return {
      ok: true,
      message: `Connected to Jira as **${plain(json.displayName) || account}**.`,
    };
  }
  if (status === 401) {
    return {
      ok: false,
      box: "token",
      message: `Jira refused the token. Were you logged in as **${account}** when you made it? A token of another account doesn't work, and one **with scopes** doesn't either. Make a new one and paste it.`,
    };
  }
  if (status === 403) {
    return {
      ok: false,
      box: "account",
      message: `Jira knows **${account}**, but doesn't let it in. Log in to Jira once with this account in your browser. If that doesn't work, ask an administrator of Jira to give it access.`,
    };
  }
  if (status === 404 || (status >= 300 && status < 400)) {
    return {
      ok: false,
      box: "site",
      message:
        "There is no Jira at this address. Open Jira in your browser and copy the address from the top.",
    };
  }
  return unexpected("Jira", status);
};

/** What the application may do, as a bearer token; or what is wrong. */
const entraToken = async (
  { tenant, client, secret }: Answers,
  scope: string,
  more: Record<string, [string, string]> = {},
): Promise<{ token: string } | TestResult> => {
  const { status, json } = await ask(EntraTokenUrl(tenant), {
    method: "POST",
    form: {
      grant_type: "client_credentials",
      client_id: client,
      client_secret: secret,
      scope,
    },
  });
  if (status === 200 && typeof json?.access_token === "string") {
    return { token: json.access_token };
  }
  const code = /AADSTS(\d+)/.exec(String(json?.error_description))?.[1];
  const known: Record<string, [string, string]> = {
    "7000215": [
      "secret",
      "Microsoft refused the client secret. Copy what is in the column **Value**, not the **Secret ID**. If it is hidden already, make a new client secret.",
    ],
    "7000222": [
      "secret",
      "This client secret has ended. Make a new one and paste its **Value**.",
    ],
    "700016": [
      "client",
      "Microsoft doesn't know this application. Copy the **Application (client) ID** again. Did you swap the two IDs?",
    ],
    "90002": [
      "tenant",
      "Microsoft doesn't know this directory. Copy the **Directory (tenant) ID** again. Did you swap the two IDs?",
    ],
    ...more,
  };
  if (code && known[code]) {
    const [box, message] = known[code];
    return { ok: false, box, message };
  }
  return code
    ? {
        ok: false,
        message: `Microsoft refused the application, with the code \`AADSTS${code}\`. Give this code to your administrator.`,
      }
    : unexpected("Microsoft", status);
};

const testProject = async (
  { project, use }: Answers,
  authorization: string,
  refused: TestResult,
  app: boolean,
): Promise<TestResult> => {
  const checks: { what: string; scope: string; run: () => Promise<Answer> }[] =
    [
      {
        what: "work items",
        scope: "**Work Items**",
        run: () =>
          ask(`${project}/_apis/wit/wiql?api-version=7.1&$top=1`, {
            method: "POST",
            authorization,
            json: {
              query:
                "SELECT [System.Id] FROM WorkItems WHERE [System.TeamProject] = @project AND [System.ChangedDate] >= @today - 1",
            },
          }),
      },
      {
        what: "code",
        scope: "**Code**",
        run: () =>
          ask(`${project}/_apis/git/repositories?api-version=7.1`, {
            authorization,
          }),
      },
    ].filter(
      (_, index) => use === "both" || index === (use === "code" ? 1 : 0),
    );
  for (const { what, scope, run } of checks) {
    const { status, json } = await run();
    if (status === 200 && json) {
      continue;
    }
    // Without a valid token, Azure DevOps shows its page to log in.
    if ([203, 302, 401].includes(status)) {
      return refused;
    }
    if (status === 403) {
      return {
        ok: false,
        message: app
          ? `Azure DevOps knows the application, but doesn't let it read ${what}. Is it a member of the project, with the access level **Basic**?`
          : `The token works, but may not read ${what}. Make a new one, and tick **Read & write** under ${scope}. Your account needs access to the project too.`,
        ...(app ? {} : { box: "token" }),
      };
    }
    if (status === 404) {
      return {
        ok: false,
        box: "project",
        message:
          "Azure DevOps doesn't find this project. Open it in your browser and copy the address from the top.",
      };
    }
    return unexpected("Azure DevOps", status);
  }
  const name = plain(decodeURIComponent(project.split("/").pop() ?? ""));
  return {
    ok: true,
    message: `Connected to the project **${name}** in Azure DevOps.`,
  };
};

const testAzureDevOps = (answers: Answers) =>
  testProject(
    answers,
    basic("pat", answers.token),
    {
      ok: false,
      box: "token",
      message:
        "Azure DevOps refused the token. Copy it again, all of it. If you can't see it any more, make a new one, with your organization under **Organization**.",
    },
    false,
  );

const testAzureDevOpsApp = async (answers: Answers) => {
  const found = await entraToken(answers, AZURE_DEVOPS_SCOPE);
  return "token" in found
    ? testProject(
        answers,
        `Bearer ${found.token}`,
        {
          ok: false,
          message:
            "Microsoft knows the application, but Azure DevOps doesn't. An administrator must add it under **Organization settings** > **Users**. Wait a minute after that.",
        },
        true,
      )
    : found;
};

const TEST_CARD = {
  type: "message",
  attachments: [
    {
      contentType: "application/vnd.microsoft.card.adaptive",
      contentUrl: null as string | null,
      content: {
        $schema: "http://adaptivecards.io/schemas/adaptive-card.json",
        type: "AdaptiveCard",
        version: "1.2",
        body: [
          {
            type: "TextBlock",
            text: "Mzinga is connected to this channel. This is a test message.",
            wrap: true,
          },
        ],
      },
    },
  ],
};

const testTeamsSend = async ({ workflow }: Answers): Promise<TestResult> => {
  const split = SplitWorkflow(workflow)!;
  const url = `${split.address}${split.address.includes("?") ? "&" : "?"}sig=${encodeURIComponent(split.key)}`;
  const { status } = await ask(url, { method: "POST", json: TEST_CARD });
  if (status >= 200 && status < 300) {
    return {
      ok: true,
      message:
        "Teams took the message. **Look at the channel:** the test message must be there in a few seconds. If it isn't, open the workflow in Teams and look at its runs.",
    };
  }
  if (status === 401 || status === 403) {
    return {
      ok: false,
      box: "workflow",
      message:
        "Teams refused the address. Copy it again, all of it. Is the template **Send webhook alerts to a channel**, not one of those from certain people?",
    };
  }
  if ([400, 404, 410].includes(status)) {
    return {
      ok: false,
      box: "workflow",
      message:
        "There is no workflow at this address, or it is turned off. Open **Workflows** in Teams, and copy the address from there. Old addresses with `logic.azure.com` don't work any more.",
    };
  }
  return unexpected("Teams", status);
};

/** From the token, as far as it can be read: only to show them. */
const permissionsIn = (token: string): string[] | null => {
  try {
    const { roles = [] } = JSON.parse(
      Buffer.from(token.split(".")[1], "base64url").toString("utf8"),
    );
    return Array.isArray(roles)
      ? roles.map(plain).filter(Boolean).slice(0, 15)
      : null;
  } catch {
    return null;
  }
};

const signedInToGraph = (token: string): TestResult => {
  const permissions = permissionsIn(token);
  const start = "Microsoft accepts the application.";
  if (!permissions) {
    return { ok: true, message: start };
  }
  return {
    ok: true,
    message: permissions.length
      ? `${start} It has these permissions: **${permissions.join(", ")}**.`
      : `${start} But it has no permission in Microsoft Graph yet. Add them under **API permissions** with the type **Application**, and let an administrator click **Grant admin consent**. Only when Exchange gives it the permission for some mailboxes, this is right.`,
  };
};

const testGraph = async (answers: Answers): Promise<TestResult> => {
  const found = await entraToken(answers, GRAPH_SCOPE);
  if (!("token" in found)) {
    return found;
  }
  if (!answers.team) {
    return signedInToGraph(found.token);
  }
  const authorization = `Bearer ${found.token}`;
  const base = `https://graph.microsoft.com/v1.0/teams/${answers.team}/channels`;
  const notAllowed = (permission: string): TestResult => ({
    ok: false,
    message: `The application isn't allowed to do this yet. Under **API permissions** there must be \`${permission}\` with the type **Application**, and an administrator must have clicked **Grant admin consent**. Wait a few minutes after that.`,
  });
  const channels = await ask(base, { authorization });
  if (channels.status === 401 || channels.status === 403) {
    return notAllowed("Channel.ReadBasic.All");
  }
  if (channels.status === 404) {
    return {
      ok: false,
      box: "team",
      message:
        "Microsoft doesn't find this team. Copy the link of the team again. The application must be in the same company as the team.",
    };
  }
  const list = channels.json?.value;
  if (channels.status !== 200 || !Array.isArray(list)) {
    return unexpected("Microsoft Teams", channels.status);
  }
  if (list[0]?.id) {
    const messages = await ask(
      `${base}/${encodeURIComponent(list[0].id)}/messages?$top=1`,
      { authorization },
    );
    if (messages.status === 401 || messages.status === 403) {
      return notAllowed("ChannelMessage.Read.All");
    }
    if (messages.status !== 200) {
      return unexpected("Microsoft Teams", messages.status);
    }
  }
  const names = list
    .slice(0, 3)
    .map((channel: any) => plain(channel?.displayName))
    .filter(Boolean);
  return {
    ok: true,
    message: `Connected to Microsoft Teams. The team has ${list.length} channel${list.length === 1 ? "" : "s"}${names.length ? `, such as **${names.join(", ")}**` : ""}.`,
  };
};

const testGitHub = async ({
  repository,
  use,
  token,
}: Answers): Promise<TestResult> => {
  const authorization = `Bearer ${token}`;
  const path = new URL(repository).pathname;
  const base = `https://api.github.com/repos${path}`;
  const name = plain(path.split("/").pop());
  const { status, json } = await ask(base, { authorization });
  if (status === 401) {
    return {
      ok: false,
      box: "token",
      message:
        "GitHub refused the token. Copy it again, all of it. If you can't see it any more, or it has ended, make a new one.",
    };
  }
  if (status === 403 || status === 429) {
    return {
      ok: false,
      message:
        "GitHub knows the token, but doesn't let it in. The organization may not allow these tokens, or not for so long: ask an owner of it. If you tried many times, wait an hour.",
    };
  }
  if (status === 404) {
    return {
      ok: false,
      box: "token",
      message: `The token doesn't see the repository **${name}**. Is it chosen under **Repository access**, and is the **Resource owner** right? If GitHub says that the token is **pending**, an owner of the organization must approve it first. Is the address of the repository right?`,
    };
  }
  if (status >= 300 && status < 400) {
    return {
      ok: false,
      box: "repository",
      message:
        "The repository has a new name or a new place. Open it in your browser and copy the address from the top.",
    };
  }
  if (status !== 200 || !json) {
    return unexpected("GitHub", status);
  }
  if (use !== "pulls" && json.has_issues === false) {
    return {
      ok: false,
      box: "repository",
      message: `The token works, but issues are turned off in **${name}**. Turn them on in GitHub, under **Settings** of the repository, or choose another repository.`,
    };
  }
  for (const [what, permission, wanted] of [
    ["issues", "Issues", use !== "pulls"],
    ["pulls", "Pull requests", use !== "issues"],
  ] as const) {
    if (!wanted) {
      continue;
    }
    const found = await ask(`${base}/${what}?per_page=1`, { authorization });
    if (found.status === 403 || found.status === 404) {
      return {
        ok: false,
        box: "token",
        message: `The token works, but the permission **${permission}** is missing. Open the token in GitHub, click **Edit**, add it with **Read and write** and save. Then try again with the same token.`,
      };
    }
    if (found.status !== 200) {
      return unexpected("GitHub", found.status);
    }
  }
  return {
    ok: true,
    message: `Connected to the repository **${name}** in GitHub.${
      json.private === false
        ? " Everybody can read this repository, so the test can't see what the token may do in it. If a pipeline can't write later, look at the permissions of the token."
        : ""
    }`,
  };
};

const testGitLab = async ({
  project,
  use,
  token,
}: Answers): Promise<TestResult> => {
  const authorization = `Bearer ${token}`;
  const api = "https://gitlab.com/api/v4";
  const path = new URL(project).pathname.slice(1);
  const { status, json } = await ask(
    `${api}/projects/${encodeURIComponent(path)}`,
    { authorization },
  );
  const scope = use === "read" ? "read_api" : "api";
  const noScope: TestResult = {
    ok: false,
    box: "token",
    message: `The token works, but the scope \`${scope}\` is missing. It can't be added later: make a new token, and tick \`${scope}\`.`,
  };
  if (status === 401) {
    return {
      ok: false,
      box: "token",
      message:
        "GitLab refused the token. Copy it again, all of it. If you can't see it any more, or it has ended, make a new one.",
    };
  }
  if (status === 403) {
    return noScope;
  }
  if (status === 404 || (status >= 300 && status < 400)) {
    return {
      ok: false,
      box: "project",
      message:
        "GitLab doesn't find this project, or the account of the token isn't a member of it. Open the project in your browser with that account, and copy the address from the top.",
    };
  }
  if (status !== 200 || !json?.id) {
    return unexpected("GitLab", status);
  }
  // Only a hint: when GitLab doesn't tell the scopes, the project is enough.
  const { json: self } = await ask(`${api}/personal_access_tokens/self`, {
    authorization,
  });
  if (
    Array.isArray(self?.scopes) &&
    !self.scopes.includes("api") &&
    !self.scopes.includes(scope)
  ) {
    return noScope;
  }
  return {
    ok: true,
    message: `Connected to the project **${plain(json.name) || plain(path.split("/").pop())}** in GitLab.`,
  };
};

const testSlack = async ({
  channel,
  use,
  token,
}: Answers): Promise<TestResult> => {
  const authorization = `Bearer ${token}`;
  const api = "https://slack.com/api";
  // Slack answers 200 to a request it refuses.
  const who = await ask(`${api}/auth.test`, { method: "POST", authorization });
  if (who.status !== 200 || !who.json) {
    return unexpected("Slack", who.status);
  }
  if (!who.json.ok) {
    return {
      ok: false,
      box: "token",
      message:
        "Slack refused the token. Copy the **Bot User OAuth Token** again, all of it. If the app was removed from Slack, install it again: it then has a new token.",
    };
  }
  const given = who.headers.get("x-oauth-scopes");
  const missing = SlackScopes(use).filter(
    (scope) => given !== null && !given.split(/,\s*/).includes(scope),
  );
  const noScope = (scopes: string): TestResult => ({
    ok: false,
    message: `The app isn't allowed to do everything yet. Under **OAuth & Permissions** > **Bot Token Scopes**, add ${scopes}. Then install the app again on the same page: only then it counts.`,
  });
  if (missing.length) {
    return noScope(missing.map((scope) => `\`${scope}\``).join(", "));
  }
  const { status, json } = await ask(
    `${api}/conversations.info?channel=${encodeURIComponent(channel)}`,
    { authorization },
  );
  if (status !== 200 || !json) {
    return unexpected("Slack", status);
  }
  if (json.error === "missing_scope") {
    return noScope("`channels:read` and `groups:read`");
  }
  const invite =
    "Open the channel in Slack, write `/invite @Mzinga` and send it. Then try again here.";
  if (json.error === "channel_not_found") {
    return {
      ok: false,
      box: "channel",
      message: `The token works, but the app doesn't see this channel. If it is a private one, the app must be in it: ${invite} If not, copy the link of the channel again. Is it in the same workspace, **${plain(who.json.team)}**?`,
    };
  }
  if (!json.ok) {
    return unexpected("Slack", status);
  }
  const name = plain(json.channel?.name);
  if (json.channel?.is_archived) {
    return {
      ok: false,
      box: "channel",
      message: `The channel **${name}** is archived: nobody can write there. Take another one.`,
    };
  }
  if (json.channel?.is_member === false) {
    return {
      ok: false,
      message: `Almost there: the app isn't in the channel **${name}** yet. ${invite}`,
    };
  }
  return {
    ok: true,
    message: `Connected to Slack, workspace **${plain(who.json.team)}**, channel **${name}**. In the steps of a pipeline, the channel is \`${channel}\`.`,
  };
};

const testHubSpot = async ({
  use,
  access,
  token,
}: Answers): Promise<TestResult> => {
  const authorization = `Bearer ${token}`;
  for (const type of HubSpotTypes(use)) {
    const { status, json } = await ask(
      `https://api.hubapi.com/crm/objects/2026-09/${type}?limit=1`,
      { authorization },
    );
    if (status === 401) {
      return {
        ok: false,
        box: "token",
        message:
          "HubSpot refused the key. Click its name in HubSpot, then **Show** and **Copy**, and paste all of it. If somebody has rotated or deleted it, take the new one.",
      };
    }
    if (status === 403) {
      const scopes = HubSpotScopes(type, access !== "read")
        .map((scope) => `\`${scope}\``)
        .join(" and ");
      return {
        ok: false,
        box: "token",
        message: `The key works, but may not read ${type}. Click its name in HubSpot, then **Edit**, add ${scopes} and save. Then try again with the same key. If the scope is there already, your HubSpot may not include ${type}.`,
      };
    }
    if (status !== 200 || !Array.isArray(json?.results)) {
      return unexpected("HubSpot", status);
    }
  }
  return {
    ok: true,
    message: `Connected to HubSpot. The key can read ${HubSpotTypes(use).join(", ")}.${
      access === "read"
        ? ""
        : " The test changes nothing, so it can't see if the key may write. If a pipeline can't write later, look at the scopes of the key."
    }`,
  };
};

const testSalesforce = async ({
  site,
  client,
  secret,
}: Answers): Promise<TestResult> => {
  const signIn = await ask(`${site}/services/oauth2/token`, {
    method: "POST",
    form: {
      grant_type: "client_credentials",
      client_id: client,
      client_secret: secret,
    },
  });
  const token = signIn.json?.access_token;
  if (signIn.status !== 200 || typeof token !== "string") {
    const known: Record<string, [string | undefined, string]> = {
      invalid_client_id: [
        "client",
        "Salesforce doesn't know this consumer key. Copy it again, all of it. A new app can take ten minutes until it works. Is the address the one of the Salesforce where you made the app?",
      ],
      invalid_client: [
        "secret",
        "Salesforce refused the consumer secret. Copy it again, all of it. A new app can take ten minutes until it works.",
      ],
      invalid_grant: [
        undefined,
        "Salesforce knows the app, but doesn't let it sign in. Open **Policies** of the app: **Enable Client Credentials Flow** must be ticked, and an active user must be there under **Run As**. A change can take ten minutes until it works.",
      ],
      unsupported_grant_type: [
        "site",
        "Salesforce doesn't allow this way to sign in here. Is **Enable Client Credentials Flow** ticked in the settings of the app? Is the address right?",
      ],
    };
    const error = String(signIn.json?.error);
    if (Object.prototype.hasOwnProperty.call(known, error)) {
      const [box, message] = known[error];
      return { ok: false, message, ...(box ? { box } : {}) };
    }
    if (signIn.status === 404 || isElsewhere(signIn.status)) {
      return {
        ok: false,
        box: "site",
        message:
          "There is no Salesforce at this address. Log in, then copy the address from the top of your browser.",
      };
    }
    return unexpected("Salesforce", signIn.status);
  }
  // What the pipelines use, and every user may read.
  const { status, json } = await ask(
    `${site}/services/data/v66.0/query?q=${encodeURIComponent("SELECT Id FROM User LIMIT 1")}`,
    { authorization: `Bearer ${token}` },
  );
  if (status === 200 && json) {
    return {
      ok: true,
      message:
        "Connected to Salesforce. The pipelines can see and change what the user under **Run As** can.",
    };
  }
  const code = Array.isArray(json) ? json[0]?.errorCode : undefined;
  if (code === "REQUEST_LIMIT_EXCEEDED") {
    return tooMany("Salesforce");
  }
  if (code === "API_DISABLED_FOR_ORG" || code === "API_CURRENTLY_DISABLED") {
    return {
      ok: false,
      message:
        "Salesforce accepts the app, but its user may not use the API. Give the user under **Run As** the permission **API Enabled**. A few editions of Salesforce don't have the API at all.",
    };
  }
  if (status === 401 || status === 403) {
    return {
      ok: false,
      message:
        "Salesforce accepts the app, but doesn't let it use the API. In the settings of the app, the scope **Manage user data via APIs (api)** must be on the right side. The user under **Run As** needs the permission **API Enabled**.",
    };
  }
  return unexpected("Salesforce", status);
};

const testDynamics = async (answers: Answers): Promise<TestResult> => {
  const { environment, table } = answers;
  const found = await entraToken(answers, DynamicsScope(environment), {
    "500011": [
      "environment",
      "Microsoft doesn't know this environment in your directory. Copy the address again from the top of your browser. The application must be in the same company as the environment.",
    ],
  });
  if (!("token" in found)) {
    return found;
  }
  const authorization = `Bearer ${found.token}`;
  const base = `${environment}/api/data/v9.2`;
  const who = await ask(`${base}/WhoAmI`, { authorization });
  if (who.status === 401 || who.status === 403) {
    return {
      ok: false,
      message:
        "Microsoft knows the application, but Dynamics doesn't let it in. In the Power Platform admin center, it must be one of the **Application users** of this environment, active and with a **security role**. If you have just added it, wait a few minutes.",
    };
  }
  if (who.status === 404 || isElsewhere(who.status)) {
    return {
      ok: false,
      box: "environment",
      message:
        "There is no Dynamics at this address. Open it in your browser and copy the address from the top.",
    };
  }
  if (who.status !== 200 || !who.json?.UserId) {
    return unexpected("Dynamics", who.status);
  }
  if (!table) {
    return {
      ok: true,
      message:
        "Connected to Dynamics 365. Without a table, the test can't see what the security role allows.",
    };
  }
  const rows = await ask(`${base}/${table}?$top=1`, { authorization });
  if (rows.status === 403) {
    return {
      ok: false,
      message: `Connected, but the application may not read the table \`${table}\`. In the Power Platform admin center, give the application user a **security role** that may.`,
    };
  }
  if (rows.status === 404) {
    return {
      ok: false,
      box: "table",
      message: `Connected, but there is no table \`${table}\`. The API uses the plural, such as \`accounts\`; for a table of your own, with its prefix, such as \`new_projects\`.`,
    };
  }
  if (rows.status !== 200 || !Array.isArray(rows.json?.value)) {
    return unexpected("Dynamics", rows.status);
  }
  return {
    ok: true,
    message: `Connected to Dynamics 365. It can read the table **${table}**.`,
  };
};

const readServiceNow = async (
  { instance, table = "incident" }: Answers,
  authorization: string,
  refused: TestResult,
): Promise<TestResult> => {
  const { status, json } = await ask(
    `${instance}/api/now/table/${table}?sysparm_limit=1&sysparm_fields=sys_id`,
    { authorization },
  );
  if (status === 401) {
    return refused;
  }
  if (status === 403) {
    return {
      ok: false,
      message: `ServiceNow knows the user, but it may not read the table \`${table}\`. Give it the role that it needs: for incidents, \`itil\`.`,
    };
  }
  if (status === 400 || (status === 404 && json)) {
    return {
      ok: false,
      box: "table",
      message: `ServiceNow doesn't find the table \`${table}\`. Use its name, not its label: \`change_request\`, not Change.`,
    };
  }
  if (status === 404 || isElsewhere(status)) {
    return noInstance;
  }
  if (status === 200 && !json) {
    return asleep;
  }
  if (status !== 200 || !Array.isArray(json?.result)) {
    return unexpected("ServiceNow", status);
  }
  return {
    ok: true,
    message: json.result.length
      ? `Connected to ServiceNow. It can read the table **${table}**.`
      : `Connected to ServiceNow. But it sees no record in the table **${table}**: either it is empty, or the user needs another role, such as \`itil\` for incidents.`,
  };
};

const noInstance: TestResult = {
  ok: false,
  box: "instance",
  message:
    "There is no ServiceNow at this address. Open it in your browser and copy the address from the top.",
};
/** Free developer instances answer with a page while they sleep. */
const asleep: TestResult = {
  ok: false,
  box: "instance",
  message:
    "ServiceNow answered with a web page instead of data. Is it a developer instance that sleeps? Open it in your browser, wake it up and try again.",
};

const testServiceNow = (answers: Answers) =>
  readServiceNow(answers, basic(answers.account, answers.password), {
    ok: false,
    box: "password",
    message: `ServiceNow refused **${plain(answers.account)}** or the password. Enter both again. On the page of the user, **Active** must be ticked, and **Locked out** and **Password needs reset** must not.`,
  });

const testServiceNowApp = async (answers: Answers): Promise<TestResult> => {
  const { status, json } = await ask(`${answers.instance}/oauth_token.do`, {
    method: "POST",
    form: {
      grant_type: "client_credentials",
      client_id: answers.client,
      client_secret: answers.secret,
    },
  });
  if (status === 200 && typeof json?.access_token === "string") {
    return readServiceNow(answers, `Bearer ${json.access_token}`, {
      ok: false,
      message:
        "ServiceNow accepts the application, but not its user. Open the entry of the application: under **OAuth Application User** there must be an active user.",
    });
  }
  // It says the same for each of these.
  if (status === 400 || status === 401 || status === 403) {
    return {
      ok: false,
      box: "secret",
      message:
        "ServiceNow refused the application, and doesn't say why. Check these: the **Client ID** and the **Client Secret** are copied completely. The property `glide.oauth.inbound.client.credential.grant_type.enabled` is `true`. The entry has the grant type **Client Credentials** and a user under **OAuth Application User**.",
    };
  }
  if (status === 200 && !json) {
    return asleep;
  }
  return status === 404 || isElsewhere(status)
    ? noInstance
    : unexpected("ServiceNow", status);
};

const TESTS: Record<string, (answers: Answers) => Promise<TestResult>> = {
  jira: testJira,
  azuredevops: testAzureDevOps,
  "azuredevops-app": testAzureDevOpsApp,
  "teams-send": testTeamsSend,
  "teams-read": testGraph,
  github: testGitHub,
  gitlab: testGitLab,
  slack: testSlack,
  hubspot: testHubSpot,
  salesforce: testSalesforce,
  dynamics: testDynamics,
  servicenow: testServiceNow,
  "servicenow-app": testServiceNowApp,
};

/** The answers are complete and clean. Never throws because of the system. */
export const TestSetup = async (
  guideId: string,
  answers: Answers,
): Promise<TestResult> => {
  try {
    return await TESTS[guideId](answers);
  } catch (error) {
    if (error instanceof NotReached) {
      return { ok: false, message: error.message };
    }
    throw error;
  }
};
