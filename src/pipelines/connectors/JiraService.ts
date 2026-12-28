import { Connector, field, needed, part } from "./Connector";

const API = '"/rest/servicedeskapi';
const DESK = `${API}/servicedesk/" & ${part("desk")}`;
const REQUEST = `${API}/request/" & ${part("request")}`;

const desk = needed("desk", "Service desk", {
  description: 'ID, from "Read the service desks".',
});
const type = needed("type", "Request type", {
  description: 'ID, from "Read the request types".',
});
const request = needed("request", "Request", {
  description: "Key, e.g. HELP-12.",
});
const pages = {
  type: "offset",
  items: "values",
  parameter: "start",
  last: "isLastPage",
} as const;

export const JiraService: Connector = {
  label: "Jira Service Management",
  urlHelp: "The site, e.g. https://example.atlassian.net",
  signIn:
    "Type basic: the email address of the account and an API token. To see and answer all requests, the account must be an agent.",
  operations: {
    listDesks: {
      label: "Read the service desks",
      method: "GET",
      fields: [],
      path: `${API}/servicedesk"`,
      pages,
    },
    listRequestTypes: {
      label: "Read the request types",
      method: "GET",
      fields: [desk],
      path: `${DESK} & "/requesttype"`,
      pages,
    },
    listFields: {
      label: "Read the fields of a request type",
      description: "In response.body.requestTypeFields.",
      method: "GET",
      fields: [desk, type],
      path: `${DESK} & "/requesttype/" & ${part("type")} & "/field"`,
    },
    createRequest: {
      label: "Create a request",
      method: "POST",
      fields: [
        desk,
        type,
        field("summary", "Summary"),
        field("description", "Description", { kind: "long" }),
        field("customer", "On behalf of", {
          description: "Account ID of the customer. Empty: the account itself.",
        }),
        field("participants", "Participants", {
          kind: "list",
          description: "Account IDs.",
        }),
        field("fields", "Other fields", {
          kind: "object",
          description:
            'By field ID, e.g. { "customfield_10000": { "value": "High" } }.',
        }),
      ],
      path: `${API}/request"`,
      body: '(0).{ "serviceDeskId": $string($f_desk), "requestTypeId": $string($f_type), "raiseOnBehalfOf": $f_customer, "requestParticipants": $f_participants, "requestFieldValues": $merge([(0).{ "summary": $f_summary, "description": $f_description }, $f_fields]) }',
    },
    getRequest: {
      label: "Read a request",
      method: "GET",
      fields: [request],
      path: REQUEST,
    },
    findRequests: {
      label: "Find requests",
      description: "To search with JQL, use the system Jira.",
      method: "GET",
      fields: [
        field("text", "Text in the summary"),
        field("status", "Status", {
          kind: "choice",
          options: ["OPEN_REQUESTS", "CLOSED_REQUESTS", "ALL_REQUESTS"],
        }),
        field("owner", "Whose", {
          kind: "choice",
          options: [
            "OWNED_REQUESTS",
            "PARTICIPATED_REQUESTS",
            "ALL_ORGANIZATIONS",
            "APPROVER",
          ],
          description:
            "Seen from the account that signs in. Empty: its own, those it takes part in and those of its organizations.",
        }),
        field("desk", "Service desk", { description: "ID. Empty: all." }),
        field("type", "Request type", {
          description: "ID. Needs the service desk too.",
        }),
      ],
      path: `${API}/request"`,
      query:
        '(0).{ "searchTerm": $f_text, "requestStatus": $f_status, "requestOwnership": $f_owner, "serviceDeskId": $f_desk, "requestTypeId": $f_type }',
      pages,
    },
    addComment: {
      label: "Add a comment",
      method: "POST",
      fields: [
        request,
        needed("text", "Comment", { kind: "long" }),
        needed("kind", "Who sees it", {
          kind: "choice",
          options: ["customer", "team"],
        }),
      ],
      path: `${REQUEST} & "/comment"`,
      body: '(0).{ "body": $f_text, "public": $f_kind = "customer" ? true : $f_kind = "team" ? false : $error("Who sees it: use customer or team.") }',
    },
    listComments: {
      label: "Read the comments",
      method: "GET",
      fields: [request],
      path: `${REQUEST} & "/comment"`,
      pages,
    },
    listTransitions: {
      label: "Read the possible status changes",
      method: "GET",
      fields: [request],
      path: `${REQUEST} & "/transition"`,
      pages,
    },
    changeStatus: {
      label: "Change the status",
      method: "POST",
      fields: [
        request,
        needed("transition", "Status change", {
          description: 'ID, from "Read the possible status changes".',
        }),
        field("comment", "Comment", {
          kind: "long",
          description: "The customer sees it.",
        }),
      ],
      path: `${REQUEST} & "/transition"`,
      body: '(0).{ "id": $string($f_transition), "additionalComment": $exists($f_comment) ? (0).{ "body": $f_comment } }',
    },
    listApprovals: {
      label: "Read the approvals",
      method: "GET",
      fields: [request],
      path: `${REQUEST} & "/approval"`,
      pages,
    },
    answerApproval: {
      label: "Answer an approval",
      description: "The account that signs in must be an approver.",
      method: "POST",
      fields: [
        request,
        needed("approval", "Approval", {
          description: 'ID, from "Read the approvals".',
        }),
        needed("decision", "Answer", {
          kind: "choice",
          options: ["approve", "decline"],
        }),
      ],
      path: `${REQUEST} & "/approval/" & ${part("approval")}`,
      body: '(0).{ "decision": $f_decision }',
    },
  },
};
