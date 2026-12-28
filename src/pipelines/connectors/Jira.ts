import { Connector, field, needed, part } from "./Connector";

// Version 2 of the API: descriptions and comments are plain text there.
const ISSUE = `"/rest/api/2/issue/" & ${part("issue")}`;
const issue = needed("issue", "Issue", { description: "Key, e.g. ABC-12." });
const more = field("fields", "Other fields", {
  kind: "object",
  description:
    'An object as Jira expects it, e.g. { "priority": { "name": "High" } }.',
});

export const Jira: Connector = {
  label: "Jira",
  urlHelp: "The site, e.g. https://example.atlassian.net",
  signIn: "Type basic: the email address of the account and an API token.",
  operations: {
    findIssues: {
      label: "Find issues",
      method: "POST",
      fields: [
        needed("jql", "Search (JQL)", {
          kind: "long",
          description:
            "Needs a limit, e.g. project = ABC AND updated >= -1d ORDER BY key",
        }),
        field("fields", "Fields to read", {
          kind: "list",
          description: "E.g. summary, status. Empty: the usual ones.",
        }),
      ],
      path: '"/rest/api/2/search/jql"',
      body: '(0).{ "jql": $f_jql, "maxResults": 100, "fields": $exists($f_fields) ? $f_fields : ["*navigable"] }',
      pages: {
        type: "cursor",
        items: "issues",
        next: "nextPageToken",
        parameter: "nextPageToken",
        parameterIn: "body",
        last: "isLast",
      },
    },
    getIssue: {
      label: "Read an issue",
      method: "GET",
      fields: [issue],
      path: ISSUE,
    },
    createIssue: {
      label: "Create an issue",
      method: "POST",
      fields: [
        needed("project", "Project", { description: "Key, e.g. ABC." }),
        needed("type", "Issue type", { description: "Name, e.g. Task." }),
        needed("summary", "Summary"),
        field("description", "Description", { kind: "long" }),
        field("labels", "Labels", { kind: "list" }),
        more,
      ],
      path: '"/rest/api/2/issue"',
      body: '(0).{ "fields": $merge([(0).{ "project": (0).{ "key": $f_project }, "issuetype": (0).{ "name": $f_type }, "summary": $f_summary, "description": $f_description, "labels": $f_labels }, $f_fields]) }',
    },
    updateIssue: {
      label: "Change an issue",
      method: "PUT",
      fields: [
        issue,
        field("summary", "Summary"),
        field("description", "Description", { kind: "long" }),
        field("labels", "Labels", {
          kind: "list",
          description: "Replaces all labels.",
        }),
        more,
      ],
      path: ISSUE,
      body: '(0).{ "fields": $merge([(0).{ "summary": $f_summary, "description": $f_description, "labels": $f_labels }, $f_fields]) }',
    },
    addComment: {
      label: "Add a comment",
      method: "POST",
      fields: [issue, needed("text", "Comment", { kind: "long" })],
      path: `${ISSUE} & "/comment"`,
      body: '(0).{ "body": $f_text }',
    },
    listComments: {
      label: "Read the comments",
      method: "GET",
      fields: [issue],
      path: `${ISSUE} & "/comment"`,
      pages: { type: "offset", items: "comments", parameter: "startAt" },
    },
    listTransitions: {
      label: "Read the possible transitions",
      description: "Their IDs are needed to change the status.",
      method: "GET",
      fields: [issue],
      path: `${ISSUE} & "/transitions"`,
    },
    changeStatus: {
      label: "Change the status",
      method: "POST",
      fields: [
        issue,
        needed("transition", "Transition ID", {
          description: 'From "Read the possible transitions", e.g. 31.',
        }),
      ],
      path: `${ISSUE} & "/transitions"`,
      body: '(0).{ "transition": (0).{ "id": $string($f_transition) } }',
    },
  },
};
