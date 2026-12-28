import { Connector, field, needed, part } from "./Connector";

const API = '"/services/data/v66.0';
const OBJECT = `${API}/sobjects/" & ${part("object")}`;
const RECORD = `${OBJECT} & "/" & ${part("record")}`;

const object = needed("object", "Object", {
  description: "API name, e.g. Account, Contact or Invoice__c.",
});
const record = needed("record", "Record", {
  description: "Its Salesforce ID, 15 or 18 characters.",
});
const values = needed("fields", "Fields", {
  kind: "object",
  description:
    'By API name, e.g. { "Name": data.doc.name, "Website": data.doc.website }.',
});

export const Salesforce: Connector = {
  label: "Salesforce",
  urlHelp: "Your My Domain address, e.g. https://example.my.salesforce.com",
  signIn:
    "Type oauth2 with the consumer key and secret of an app that has the client credentials flow. The token address is on the same domain: https://example.my.salesforce.com/services/oauth2/token.",
  operations: {
    findRecords: {
      label: "Find records",
      method: "GET",
      fields: [
        needed("query", "Search (SOQL)", {
          kind: "long",
          description:
            "E.g. SELECT Id, Name FROM Account WHERE LastModifiedDate = TODAY. In a text from your data, put a backslash before each backslash and single quote.",
        }),
      ],
      path: `${API}/query"`,
      query: '(0).{ "q": $f_query }',
      pages: {
        type: "address",
        items: "records",
        next: "nextRecordsUrl",
        last: "done",
      },
    },
    getRecord: {
      label: "Read a record",
      method: "GET",
      fields: [
        object,
        record,
        field("fields", "Fields to read", {
          kind: "list",
          description: "E.g. Name, Website. Empty: all.",
        }),
      ],
      path: RECORD,
      query: '(0).{ "fields": $join($f_fields, ",") }',
    },
    createRecord: {
      label: "Create a record",
      method: "POST",
      fields: [object, values],
      path: OBJECT,
      body: "$f_fields",
    },
    updateRecord: {
      label: "Change a record",
      description: "Only the fields that you name.",
      method: "PATCH",
      fields: [object, record, values],
      path: RECORD,
      body: "$f_fields",
    },
    upsertRecord: {
      label: "Create or change a record by external ID",
      description: "Safe to repeat: the same external ID is the same record.",
      method: "PATCH",
      fields: [
        object,
        needed("key", "External ID field", {
          description:
            "API name of a field marked as external ID, e.g. Mzinga_ID__c.",
        }),
        needed("value", "Its value"),
        {
          ...values,
          description: `${values.description} Without the ID field.`,
        },
      ],
      path: `${OBJECT} & "/" & ${part("key")} & "/" & ${part("value")}`,
      body: "$f_fields",
    },
    deleteRecord: {
      label: "Delete a record",
      method: "DELETE",
      fields: [object, record],
      path: RECORD,
    },
  },
};
