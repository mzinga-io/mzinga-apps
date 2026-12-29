import { Connector, field, needed, part } from "./Connector";

const TABLE = `"/api/data/v9.2/" & ${part("table")}`;
const ROW = `${TABLE} & "(" & ${part("row")} & ")"`;

const table = needed("table", "Table", {
  description: "Its name for the API, a plural: e.g. accounts or contacts.",
});
const row = needed("row", "Row", {
  description: "Its ID, e.g. 00000000-0000-0000-0000-000000000001.",
});
const columns = field("columns", "Columns to read", {
  kind: "list",
  description: "E.g. name, websiteurl. Empty: all, which is slower.",
});
const values = needed("fields", "Columns", {
  kind: "object",
  description:
    'By logical name, e.g. { "name": data.doc.name }. A link to another row: { "primarycontactid@odata.bind": "/contacts(" & id & ")" }.',
});

export const Dynamics: Connector = {
  label: "Dynamics 365 (Dataverse)",
  urlHelp: "The environment, e.g. https://example.crm4.dynamics.com",
  signIn:
    "Type oauth2 with a Microsoft Entra application that is an application user of the environment. Scope: the address of the environment with /.default at the end.",
  headers: {
    "OData-MaxVersion": "4.0",
    "OData-Version": "4.0",
    Prefer: "return=representation,odata.maxpagesize=1000",
  },
  operations: {
    findRows: {
      label: "Find rows",
      method: "GET",
      fields: [
        table,
        field("filter", "Filter (OData)", {
          kind: "long",
          description:
            "E.g. statecode eq 0 and contains(name,'Example'). In a text from your data, write each single quote twice.",
        }),
        columns,
        field("order", "Order", { description: "E.g. name asc." }),
      ],
      path: TABLE,
      query:
        '(0).{ "$filter": $f_filter, "$select": $join($f_columns, ","), "$orderby": $f_order }',
      pages: { type: "address", items: "value", next: "@odata.nextLink" },
    },
    getRow: {
      label: "Read a row",
      method: "GET",
      fields: [table, row, columns],
      path: ROW,
      query: '(0).{ "$select": $join($f_columns, ",") }',
    },
    createRow: {
      label: "Create a row",
      method: "POST",
      fields: [table, values],
      path: TABLE,
      body: "$f_fields",
    },
    updateRow: {
      label: "Change a row",
      description: "Only the columns that you name. The row must exist.",
      method: "PATCH",
      // Without it, Dataverse creates a row that isn't there.
      headers: { "If-Match": "*" },
      fields: [table, row, values],
      path: ROW,
      body: "$f_fields",
    },
    upsertRow: {
      label: "Create or change a row by key",
      description: "Safe to repeat: the same key is the same row.",
      method: "PATCH",
      fields: [
        table,
        needed("key", "Key column", {
          description:
            "Logical name of a text column that is an alternate key of the table.",
        }),
        needed("value", "Its value", {
          description: "Dataverse refuses / < > * % & : \\ ? and + in a key.",
        }),
        { ...values, description: `${values.description} Without the key.` },
      ],
      path: `${TABLE} & "(" & ${part("key")} & "='" & $encodeUrlComponent($replace($string($f_value), "'", "''")) & "')"`,
      body: "$f_fields",
    },
    deleteRow: {
      label: "Delete a row",
      method: "DELETE",
      fields: [table, row],
      path: ROW,
    },
  },
};
