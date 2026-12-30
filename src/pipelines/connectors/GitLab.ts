import { Connector, field, needed, part } from "./Connector";

const PROJECT = `"/api/v4/projects/" & ${part("project")}`;
const ISSUE = `${PROJECT} & "/issues/" & ${part("issue")}`;
const MERGE_REQUEST = `${PROJECT} & "/merge_requests/" & ${part("mergeRequest")}`;

const project = needed("project", "Project", {
  description: "Path or ID, e.g. example-group/example-project.",
});
const issue = needed("issue", "Issue", {
  description: "The number in its address (iid).",
});
const mergeRequest = needed("mergeRequest", "Merge request", {
  description: "The number in its address (iid).",
});
const text = needed("text", "Comment", {
  kind: "long",
  description: "Markdown.",
});
const labels = field("labels", "Labels", { kind: "list" });
const LABELS = '"labels": $exists($f_labels) ? $join($f_labels, ",")';
const pages = { type: "link" } as const;

export const GitLab: Connector = {
  label: "GitLab",
  defaultUrl: "https://gitlab.com",
  urlHelp:
    "Your own server, e.g. https://gitlab.example.com. Empty: the address of the credential, or gitlab.com",
  signIn: "Type bearer: an access token with the scope api or read_api.",
  operations: {
    listIssues: {
      label: "Read issues",
      method: "GET",
      fields: [
        project,
        field("search", "Search", {
          description: "Words in title or description.",
        }),
        field("state", "State", {
          kind: "choice",
          options: ["opened", "closed", "all"],
        }),
        labels,
        field("updatedAfter", "Changed after", {
          description: "E.g. 2026-12-01T00:00:00Z.",
        }),
      ],
      path: `${PROJECT} & "/issues"`,
      query: `(0).{ "per_page": 100, "search": $f_search, "state": $f_state, ${LABELS}, "updated_after": $f_updatedAfter }`,
      pages,
    },
    getIssue: {
      label: "Read an issue",
      method: "GET",
      fields: [project, issue],
      path: ISSUE,
    },
    createIssue: {
      label: "Create an issue",
      method: "POST",
      fields: [
        project,
        needed("title", "Title"),
        field("description", "Description", {
          kind: "long",
          description: "Markdown.",
        }),
        labels,
      ],
      path: `${PROJECT} & "/issues"`,
      body: `(0).{ "title": $f_title, "description": $f_description, ${LABELS} }`,
    },
    updateIssue: {
      label: "Change an issue",
      method: "PUT",
      fields: [
        project,
        issue,
        field("title", "Title"),
        field("description", "Description", { kind: "long" }),
        field("labels", "Labels", {
          kind: "list",
          description: "Replaces all labels.",
        }),
        field("state", "Close or reopen", {
          kind: "choice",
          options: ["close", "reopen"],
        }),
      ],
      path: ISSUE,
      body: `(0).{ "title": $f_title, "description": $f_description, ${LABELS}, "state_event": $f_state }`,
    },
    addComment: {
      label: "Comment on an issue",
      method: "POST",
      fields: [project, issue, text],
      path: `${ISSUE} & "/notes"`,
      body: '(0).{ "body": $f_text }',
    },
    listComments: {
      label: "Read the comments of an issue",
      method: "GET",
      fields: [project, issue],
      path: `${ISSUE} & "/notes"`,
      query: '(0).{ "per_page": 100, "activity_filter": "only_comments" }',
      pages,
    },
    listMergeRequests: {
      label: "Read merge requests",
      method: "GET",
      fields: [
        project,
        field("state", "State", {
          kind: "choice",
          options: ["opened", "closed", "merged", "all"],
        }),
      ],
      path: `${PROJECT} & "/merge_requests"`,
      query: '(0).{ "per_page": 100, "state": $f_state }',
      pages,
    },
    getMergeRequest: {
      label: "Read a merge request",
      method: "GET",
      fields: [project, mergeRequest],
      path: MERGE_REQUEST,
    },
    commentMergeRequest: {
      label: "Comment on a merge request",
      method: "POST",
      fields: [project, mergeRequest, text],
      path: `${MERGE_REQUEST} & "/notes"`,
      body: '(0).{ "body": $f_text }',
    },
    listMergeRequestComments: {
      label: "Read the comments of a merge request",
      method: "GET",
      fields: [project, mergeRequest],
      path: `${MERGE_REQUEST} & "/notes"`,
      query: '(0).{ "per_page": 100 }',
      pages,
    },
  },
};
