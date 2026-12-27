import { Connector, field, needed, part } from "./Connector";

const VERSION = '"api-version": "7.1"';
const COMMENTS_VERSION = '"api-version": "7.1-preview.4"';
const ITEM = `"/_apis/wit/workItems/" & ${part("item")}`;
const PULL_REQUESTS = `"/_apis/git/repositories/" & ${part("repository")} & "/pullRequests"`;
const PULL_REQUEST = `${PULL_REQUESTS} & "/" & ${part("pullRequest")}`;

const item = needed("item", "Work item", { description: "ID, e.g. 1234." });
const repository = needed("repository", "Repository", {
  description: "Name or ID.",
});
const pullRequest = needed("pullRequest", "Pull request", {
  description: "ID.",
});
const more = field("fields", "Other fields", {
  kind: "object",
  description:
    'By reference name, e.g. { "System.AreaPath": "Example\\\\Team", "System.Tags": "a; b" }.',
});
const set = (path: string, name: string) =>
  `$exists($f_${name}) ? (0).{ "op": "add", "path": "/fields/${path}", "value": $f_${name} }`;
const changes = (...own: string[]) =>
  `[${[
    ...own,
    '$exists($f_fields) ? $each($f_fields, function($v, $k) { (0).{ "op": "add", "path": "/fields/" & $k, "value": $v } })',
  ].join(", ")}]`;

export const AzureDevOps: Connector = {
  label: "Azure DevOps",
  urlHelp:
    "Organization and project, e.g. https://dev.azure.com/example-org/example-project",
  signIn:
    "Type basic with a personal access token of this organization as the password and any user name, or type oauth2 with a Microsoft Entra application.",
  operations: {
    findWorkItems: {
      label: "Find work items",
      description:
        'Returns only IDs, in response.body.workItems. Then use "Read work items".',
      method: "POST",
      fields: [
        needed("query", "Search (WIQL)", {
          kind: "long",
          description:
            "E.g. SELECT [System.Id] FROM WorkItems WHERE [System.State] = 'Active' AND [System.TeamProject] = @project",
        }),
        field("limit", "Most items", {
          description: "Empty: 200, as many as one step can read.",
        }),
      ],
      path: '"/_apis/wit/wiql"',
      query: `(0).{ ${VERSION}, "$top": $exists($f_limit) ? $f_limit : 200 }`,
      body: '(0).{ "query": $f_query }',
    },
    readWorkItems: {
      label: "Read work items",
      description: "In response.body.value.",
      method: "POST",
      fields: [
        needed("ids", "IDs", {
          kind: "list",
          description:
            "At most 200, e.g. JSONata response.body.workItems.id after a search.",
        }),
        field("fields", "Fields to read", {
          kind: "list",
          description: "E.g. System.Title, System.State. Empty: all.",
        }),
      ],
      path: '($count($f_ids) > 200 ? $error("Azure DevOps reads at most 200 work items at once."); "/_apis/wit/workitemsbatch")',
      query: `(0).{ ${VERSION} }`,
      body: '(0).{ "ids": [$map($f_ids, function($id) { $number($id) })], "fields": $f_fields, "errorPolicy": "Omit" }',
    },
    getWorkItem: {
      label: "Read a work item",
      method: "GET",
      fields: [item],
      path: ITEM,
      query: `(0).{ ${VERSION} }`,
    },
    createWorkItem: {
      label: "Create a work item",
      method: "POST",
      fields: [
        needed("type", "Type", { description: "E.g. Task or User Story." }),
        needed("title", "Title"),
        field("description", "Description", {
          kind: "long",
          description: "HTML.",
        }),
        more,
      ],
      path: `"/_apis/wit/workitems/$" & ${part("type")}`,
      query: `(0).{ ${VERSION} }`,
      contentType: "application/json-patch+json",
      body: changes(
        set("System.Title", "title"),
        set("System.Description", "description"),
      ),
    },
    updateWorkItem: {
      label: "Change a work item",
      method: "PATCH",
      fields: [
        item,
        field("title", "Title"),
        field("state", "State", { description: "E.g. Closed." }),
        field("description", "Description", {
          kind: "long",
          description: "HTML.",
        }),
        more,
      ],
      path: ITEM,
      query: `(0).{ ${VERSION} }`,
      contentType: "application/json-patch+json",
      body: changes(
        set("System.Title", "title"),
        set("System.State", "state"),
        set("System.Description", "description"),
      ),
    },
    addComment: {
      label: "Add a comment to a work item",
      method: "POST",
      fields: [
        item,
        needed("text", "Comment", { kind: "long", description: "Markdown." }),
      ],
      path: `${ITEM} & "/comments"`,
      query: `(0).{ ${COMMENTS_VERSION}, "format": "Markdown" }`,
      body: '(0).{ "text": $f_text }',
    },
    listComments: {
      label: "Read the comments of a work item",
      method: "GET",
      fields: [item],
      path: `${ITEM} & "/comments"`,
      query: `(0).{ ${COMMENTS_VERSION} }`,
      pages: {
        type: "cursor",
        items: "comments",
        next: "continuationToken",
        parameter: "continuationToken",
      },
    },
    listPullRequests: {
      label: "Read pull requests",
      method: "GET",
      fields: [
        repository,
        field("status", "Status", {
          kind: "choice",
          options: ["active", "completed", "abandoned", "all"],
        }),
      ],
      path: PULL_REQUESTS,
      query: `(0).{ ${VERSION}, "$top": 100, "searchCriteria.status": $f_status }`,
      pages: { type: "offset", items: "value", parameter: "$skip" },
    },
    listPullRequestComments: {
      label: "Read the comments of a pull request",
      description: "Threads with their comments, in response.body.value.",
      method: "GET",
      fields: [repository, pullRequest],
      path: `${PULL_REQUEST} & "/threads"`,
      query: `(0).{ ${VERSION} }`,
    },
    commentPullRequest: {
      label: "Comment on a pull request",
      method: "POST",
      fields: [
        repository,
        pullRequest,
        needed("text", "Comment", { kind: "long", description: "Markdown." }),
      ],
      path: `${PULL_REQUEST} & "/threads"`,
      query: `(0).{ ${VERSION} }`,
      body: '(0).{ "comments": [(0).{ "parentCommentId": 0, "content": $f_text, "commentType": 1 }], "status": 1 }',
    },
    setPullRequestStatus: {
      label: "Set a status on a pull request",
      method: "POST",
      fields: [
        repository,
        pullRequest,
        needed("state", "State", {
          kind: "choice",
          options: ["pending", "succeeded", "failed", "error", "notApplicable"],
        }),
        needed("name", "Name of the check", { description: "E.g. mzinga." }),
        needed("description", "Text"),
      ],
      path: `${PULL_REQUEST} & "/statuses"`,
      query: `(0).{ ${VERSION} }`,
      body: '(0).{ "state": $f_state, "description": $f_description, "context": (0).{ "name": $f_name, "genre": "mzinga" } }',
    },
  },
};
