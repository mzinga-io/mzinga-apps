import { Connector, field, needed, part } from "./Connector";

const REPOSITORY = `"/repos/" & ${part("owner")} & "/" & ${part("repository")}`;
const ISSUE = `${REPOSITORY} & "/issues/" & ${part("issue")}`;
const PULL_REQUEST = `${REPOSITORY} & "/pulls/" & ${part("pullRequest")}`;

const owner = needed("owner", "Owner", {
  description: "Organization or user, e.g. example-org.",
});
const repository = needed("repository", "Repository", {
  description: "Its name, e.g. example-app.",
});
const issue = needed("issue", "Issue or pull request", {
  description: "Its number.",
});
const pullRequest = needed("pullRequest", "Pull request", {
  description: "Its number.",
});
const labels = field("labels", "Labels", { kind: "list" });
const pages = { type: "link" } as const;

export const GitHub: Connector = {
  label: "GitHub",
  defaultUrl: "https://api.github.com",
  urlHelp:
    "Only for GitHub Enterprise Server, e.g. https://github.example.com/api/v3. Empty: the address of the credential, or github.com",
  signIn: "Type bearer: a fine-grained personal access token.",
  headers: {
    accept: "application/vnd.github+json",
    "x-github-api-version": "2026-03-10",
    // GitHub refuses requests without one.
    "user-agent": "mzinga",
  },
  operations: {
    listIssues: {
      label: "Read issues",
      description: "Pull requests are in the list too, with pull_request.",
      method: "GET",
      fields: [
        owner,
        repository,
        field("state", "State", {
          kind: "choice",
          options: ["open", "closed", "all"],
        }),
        labels,
        field("since", "Changed after", {
          description: "E.g. 2026-12-01T00:00:00Z.",
        }),
      ],
      path: `${REPOSITORY} & "/issues"`,
      query:
        '(0).{ "per_page": 100, "state": $f_state, "labels": $exists($f_labels) ? $join($f_labels, ","), "since": $f_since }',
      pages,
    },
    search: {
      label: "Search issues and pull requests",
      method: "GET",
      fields: [
        needed("query", "Search", {
          description:
            "With is:issue or is:pull-request, e.g. repo:example-org/example-app is:issue is:open",
        }),
      ],
      path: '"/search/issues"',
      query: '(0).{ "per_page": 100, "q": $f_query }',
      pages: { ...pages, items: "items" },
    },
    getIssue: {
      label: "Read an issue",
      method: "GET",
      fields: [owner, repository, issue],
      path: ISSUE,
    },
    createIssue: {
      label: "Create an issue",
      method: "POST",
      fields: [
        owner,
        repository,
        needed("title", "Title"),
        field("text", "Text", { kind: "long", description: "Markdown." }),
        labels,
        field("assignees", "Assignees", { kind: "list" }),
      ],
      path: `${REPOSITORY} & "/issues"`,
      body: '(0).{ "title": $f_title, "body": $f_text, "labels": $f_labels, "assignees": $f_assignees }',
    },
    updateIssue: {
      label: "Change an issue",
      method: "PATCH",
      fields: [
        owner,
        repository,
        issue,
        field("title", "Title"),
        field("text", "Text", { kind: "long" }),
        field("state", "State", {
          kind: "choice",
          options: ["open", "closed"],
        }),
        field("labels", "Labels", {
          kind: "list",
          description: "Replaces all labels.",
        }),
      ],
      path: ISSUE,
      body: '(0).{ "title": $f_title, "body": $f_text, "state": $f_state, "labels": $f_labels }',
    },
    addComment: {
      label: "Comment on an issue or pull request",
      method: "POST",
      fields: [
        owner,
        repository,
        issue,
        needed("text", "Comment", { kind: "long", description: "Markdown." }),
      ],
      path: `${ISSUE} & "/comments"`,
      body: '(0).{ "body": $f_text }',
    },
    listComments: {
      label: "Read the comments of an issue or pull request",
      method: "GET",
      fields: [owner, repository, issue],
      path: `${ISSUE} & "/comments"`,
      query: '(0).{ "per_page": 100 }',
      pages,
    },
    listPullRequests: {
      label: "Read pull requests",
      method: "GET",
      fields: [
        owner,
        repository,
        field("state", "State", {
          kind: "choice",
          options: ["open", "closed", "all"],
        }),
      ],
      path: `${REPOSITORY} & "/pulls"`,
      query: '(0).{ "per_page": 100, "state": $f_state }',
      pages,
    },
    getPullRequest: {
      label: "Read a pull request",
      method: "GET",
      fields: [owner, repository, pullRequest],
      path: PULL_REQUEST,
    },
    listReviews: {
      label: "Read the reviews of a pull request",
      method: "GET",
      fields: [owner, repository, pullRequest],
      path: `${PULL_REQUEST} & "/reviews"`,
      query: '(0).{ "per_page": 100 }',
      pages,
    },
    review: {
      label: "Review a pull request",
      method: "POST",
      fields: [
        owner,
        repository,
        pullRequest,
        needed("event", "Result", {
          kind: "choice",
          options: ["COMMENT", "APPROVE", "REQUEST_CHANGES"],
        }),
        field("text", "Text", {
          kind: "long",
          description: "Needed unless the result is APPROVE.",
        }),
      ],
      path: `${PULL_REQUEST} & "/reviews"`,
      body: '(0).{ "event": $f_event, "body": $f_text }',
    },
  },
};
