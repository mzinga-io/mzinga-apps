import { Connector, field, needed, part } from "./Connector";

// HubSpot supports a version for 18 months after its release.
const OBJECTS = '"/crm/objects/2026-09/"';
const TYPE = `${OBJECTS} & ${part("type")}`;
const RECORD = `${TYPE} & "/" & ${part("record")}`;

const types = "companies, contacts, deals, tickets, or the ID of a custom one.";
const type = needed("type", "Type of record", { description: types });
const record = needed("record", "Record", {
  description: "Its ID, or the value of the property below.",
});
const idProperty = field("idProperty", "Find it by", {
  description:
    "A property with unique values, e.g. email for contacts. Empty: the ID.",
});
const properties = field("properties", "Properties to read", {
  kind: "list",
  description: "E.g. name, domain. Empty: HubSpot's usual ones.",
});
const values = needed("fields", "Properties", {
  kind: "object",
  description:
    'By internal name, e.g. { "name": data.doc.name, "domain": data.doc.website }.',
});

export const HubSpot: Connector = {
  label: "HubSpot",
  defaultUrl: "https://api.hubapi.com",
  urlHelp: "Leave empty",
  signIn:
    "Type bearer: a service key, or the access token of a private app, with the scopes for the records it reads or changes.",
  operations: {
    findRecords: {
      label: "Find records",
      description:
        "At most 10,000: HubSpot refuses a search with more. New records can take a moment to appear.",
      method: "POST",
      fields: [
        type,
        field("query", "Text to find", {
          description: "In the usual properties, such as name and email.",
        }),
        field("filters", "Filters", {
          kind: "object",
          description:
            'All must match, e.g. [{ "propertyName": "domain", "operator": "EQ", "value": data.doc.domain }].',
        }),
        properties,
      ],
      path: `${TYPE} & "/search"`,
      body: '(0).{ "query": $f_query, "filterGroups": $exists($f_filters) ? [(0).{ "filters": [$f_filters] }], "properties": $f_properties, "limit": 200 }',
      pages: {
        type: "cursor",
        items: "results",
        next: "paging.next.after",
        parameter: "after",
        parameterIn: "body",
      },
    },
    getRecord: {
      label: "Read a record",
      method: "GET",
      fields: [type, record, idProperty, properties],
      path: RECORD,
      query:
        '(0).{ "idProperty": $f_idProperty, "properties": $join($f_properties, ",") }',
    },
    createRecord: {
      label: "Create a record",
      method: "POST",
      fields: [type, values],
      path: TYPE,
      body: '(0).{ "properties": $f_fields }',
    },
    updateRecord: {
      label: "Change a record",
      description: "Only the properties that you name.",
      method: "PATCH",
      fields: [type, record, idProperty, values],
      path: RECORD,
      query: '(0).{ "idProperty": $f_idProperty }',
      body: '(0).{ "properties": $f_fields }',
    },
    deleteRecord: {
      label: "Delete a record",
      description: "It goes to HubSpot's recycling bin.",
      method: "DELETE",
      fields: [
        type,
        needed("record", "Record", { description: "Its ID in HubSpot." }),
      ],
      path: RECORD,
    },
    linkRecords: {
      label: "Link two records",
      description: "Safe to repeat.",
      method: "PUT",
      fields: [
        type,
        needed("record", "Record", { description: "Its ID in HubSpot." }),
        needed("toType", "Type of the other record", { description: types }),
        needed("toRecord", "Other record", {
          description: "Its ID in HubSpot.",
        }),
      ],
      path: `${RECORD} & "/associations/default/" & ${part("toType")} & "/" & ${part("toRecord")}`,
    },
  },
};
