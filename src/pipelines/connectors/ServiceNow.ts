import { Connector, field, needed, part } from "./Connector";

const TABLES = '"/api/now/table/"';
const TABLE = `${TABLES} & ${part("table")}`;
const RECORD = `${TABLE} & "/" & ${part("record")}`;

const table = needed("table", "Table", {
  description: "Its name, e.g. incident, change_request or cmdb_ci.",
});
const record = needed("record", "Record", {
  description: "Its sys_id, 32 characters. Not the number, such as INC0010001.",
});
const columns = field("columns", "Fields to read", {
  kind: "list",
  description: "E.g. number, short_description, sys_id. Empty: all.",
});
const display = field("display", "Values of choices and references", {
  kind: "choice",
  options: ["false", "true", "all"],
  description:
    "false: as stored, e.g. 1. true: as people see them, e.g. New. all: both. Empty: false.",
});
const values = needed("fields", "Fields", {
  kind: "object",
  description:
    'By column name, e.g. { "short_description": data.doc.title }. A reference takes a sys_id.',
});
const level = (name: string, label: string) =>
  field(name, label, {
    kind: "choice",
    options: ["1", "2", "3"],
    description: "1 is the highest.",
  });
const read =
  '"sysparm_fields": $join($f_columns, ","), "sysparm_display_value": $f_display, "sysparm_exclude_reference_link": "true"';

export const ServiceNow: Connector = {
  label: "ServiceNow",
  urlHelp: "The instance, e.g. https://example.service-now.com",
  signIn:
    "Type oauth2 with the client credentials grant, token address https://example.service-now.com/oauth_token.do, or type basic with an integration user. The roles of the user decide what it may read and change.",
  operations: {
    findRecords: {
      label: "Find records",
      description:
        "ServiceNow can ignore a condition with a wrong field name, and then returns more records. Try the search before you use its result to change something.",
      method: "GET",
      fields: [
        table,
        field("query", "Search (encoded query)", {
          kind: "long",
          description:
            "E.g. active=true^priority=1. In ServiceNow: right-click the filter of a list, then Copy query.",
        }),
        columns,
        display,
      ],
      path: TABLE,
      // Without an order, a record can be on two pages, or on none.
      query: `(0).{ "sysparm_query": ($q := $exists($f_query) ? $string($f_query) : ""; $contains($q, "ORDERBY") ? $q : $q = "" ? "ORDERBYsys_id" : $q & "^ORDERBYsys_id"), "sysparm_limit": 500, ${read} }`,
      pages: { type: "link", items: "result" },
    },
    getRecord: {
      label: "Read a record",
      description: "In response.body.result.",
      method: "GET",
      fields: [table, record, columns, display],
      path: RECORD,
      query: `(0).{ ${read} }`,
    },
    createRecord: {
      label: "Create a record",
      method: "POST",
      fields: [table, values],
      path: TABLE,
      body: "$f_fields",
    },
    updateRecord: {
      label: "Change a record",
      description: "Only the fields that you name.",
      method: "PATCH",
      fields: [table, record, values],
      path: RECORD,
      body: "$f_fields",
    },
    deleteRecord: {
      label: "Delete a record",
      method: "DELETE",
      fields: [table, record],
      path: RECORD,
    },
    createIncident: {
      label: "Create an incident",
      description: "The number and sys_id are in response.body.result.",
      method: "POST",
      fields: [
        needed("title", "Short description"),
        field("description", "Description", { kind: "long" }),
        level("impact", "Impact"),
        level("urgency", "Urgency"),
        field("caller", "Caller", { description: "sys_id of a user." }),
        field("group", "Assignment group", { description: "sys_id." }),
        field("fields", "Other fields", {
          kind: "object",
          description: 'E.g. { "category": "network" }.',
        }),
      ],
      path: `${TABLES} & "incident"`,
      body: '$merge([(0).{ "short_description": $f_title, "description": $f_description, "impact": $f_impact, "urgency": $f_urgency, "caller_id": $f_caller, "assignment_group": $f_group }, $f_fields])',
    },
    addComment: {
      label: "Add a comment or a work note",
      method: "PATCH",
      fields: [
        table,
        record,
        needed("text", "Text", { kind: "long" }),
        needed("kind", "Who sees it", {
          kind: "choice",
          options: ["customer", "team"],
          description: "customer: a comment. team: a work note.",
        }),
      ],
      path: RECORD,
      body: '$f_kind = "customer" ? (0).{ "comments": $f_text } : $f_kind = "team" ? (0).{ "work_notes": $f_text } : $error("Who sees it: use customer or team.")',
    },
  },
};
