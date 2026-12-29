import type { HelpPart } from "../HelpHtml";

/**
 * Filters of access rules, on one set of documents. An integration test runs
 * every one of them against the database, so the effects are what happens.
 */
export const FILTER_FIELDS = [
  { name: "name", type: "text" },
  { name: "status", type: "select", options: ["open", "closed"] },
  { name: "country", type: "text" },
  { name: "price", type: "number" },
  { name: "secret", type: "checkbox" },
  { name: "validUntil", type: "date" },
  { name: "areas", type: "text", hasMany: true },
  {
    name: "address",
    type: "group",
    fields: [{ name: "city", type: "text" }],
  },
];

export const FILTER_DOCUMENTS: Record<string, any>[] = [
  {
    name: "Price list",
    status: "open",
    country: "it",
    price: 50,
    secret: false,
    validUntil: "2027-01-31T12:00:00.000Z",
    areas: ["sales", "press"],
    address: { city: "Rome" },
  },
  {
    name: "Contract",
    status: "closed",
    country: "ch",
    price: 500,
    secret: true,
    validUntil: "2026-06-30T12:00:00.000Z",
    areas: ["legal"],
    address: { city: "Zurich" },
  },
  {
    name: "Offer",
    status: "open",
    country: "it",
    price: 120,
    secret: true,
    validUntil: "2027-12-31T12:00:00.000Z",
    areas: ["sales"],
    address: { city: "Milan" },
  },
  { name: "Old note" },
];

/** `[filter, documents that stay, in words]` */
export const FILTERS: Record<
  string,
  [Record<string, any>, string[], string][]
> = {
  values: [
    [
      { status: { equals: "open" } },
      ["Price list", "Offer"],
      "Exactly this value. Capital letters count: `Open` finds nothing",
    ],
    [
      { status: { not_equals: "open" } },
      ["Contract", "Old note"],
      "Every other value, **and documents without a value**",
    ],
    [
      { country: { in: ["it", "fr"] } },
      ["Price list", "Offer"],
      "One of these values",
    ],
    [
      { country: { not_in: ["it", "fr"] } },
      ["Contract", "Old note"],
      "None of these values, or no value",
    ],
    [
      { price: { less_than: 120 } },
      ["Price list"],
      "Below 120. A document without a price is never below or above",
    ],
    [
      { price: { less_than_equal: 120 } },
      ["Price list", "Offer"],
      "Up to and with 120. Also `greater_than` and `greater_than_equal`",
    ],
    [
      {
        and: [{ price: { greater_than: 100 } }, { price: { less_than: 200 } }],
      },
      ["Offer"],
      "Between two numbers: one filter for each end, joined with `and`",
    ],
    [
      { name: { contains: "li" } },
      ["Price list"],
      "This text is somewhere in the value. Capital letters don't count",
    ],
    [
      { name: { like: "list price" } },
      ["Price list"],
      "All these words, in any order",
    ],
  ],
  empty: [
    [
      { price: { exists: true } },
      ["Price list", "Contract", "Offer"],
      "With any value",
    ],
    [{ price: { exists: false } }, ["Old note"], "Without a value"],
    [
      { secret: { equals: false } },
      ["Price list"],
      "Only those where the box was saved as off. **“Old note” is missing:** it has no value",
    ],
    [
      { secret: { not_equals: true } },
      ["Price list", "Old note"],
      "Off, or without a value. **Usually this is what you want**",
    ],
  ],
  inside: [
    [
      { "address.city": { equals: "Rome" } },
      ["Price list"],
      "A field in a group: write a dot between the names. The same for a field in a list, such as `lines.product`: one row is enough",
    ],
    [
      { areas: { equals: "sales" } },
      ["Price list", "Offer"],
      "A field with several values: one of them is enough",
    ],
    [
      { validUntil: { greater_than: "2027-01-01" } },
      ["Price list", "Offer"],
      "After a day, written as year-month-day. The day is fixed: it doesn't move on by itself",
    ],
  ],
  several: [
    [
      {
        status: { equals: "open" },
        country: { equals: "it" },
        secret: { equals: false },
      },
      ["Price list"],
      "Several fields: **all** must match",
    ],
    [
      { or: [{ country: { equals: "ch" } }, { price: { less_than: 100 } }] },
      ["Price list", "Contract"],
      "`or`: **one** must match. Square brackets around the list, and each filter in its own curly brackets",
    ],
    [
      {
        and: [
          { status: { equals: "open" } },
          {
            or: [{ price: { less_than: 100 } }, { country: { equals: "ch" } }],
          },
        ],
      },
      ["Price list"],
      "Open, and also cheap or Swiss",
    ],
  ],
};

/** Refused when the rule is saved: `[filter, what is wrong, correct]`. */
export const WRONG_FILTERS: [unknown, string, Record<string, any>][] = [
  [
    { status: "open" },
    "The operator is missing",
    { status: { equals: "open" } },
  ],
  [
    { status: { equal: "open" } },
    "The operator is called `equals`",
    { status: { equals: "open" } },
  ],
  [
    { address: { city: { equals: "Rome" } } },
    "A field in a group needs a dot",
    { "address.city": { equals: "Rome" } },
  ],
  [
    { stauts: { equals: "open" } },
    "The collection has no field `stauts`",
    { status: { equals: "open" } },
  ],
];

const code = (value: unknown): string =>
  `\`${JSON.stringify(value)
    .replace(/([{,:])(?=["{[\d]|true|false)/g, "$1 ")
    .replace(/\}/g, " }")}\``;
const shown = (value: any): string =>
  value === undefined
    ? "–"
    : typeof value === "object"
      ? Array.isArray(value)
        ? value.join(", ")
        : value.city
      : String(value).slice(0, 24).replace(/T.*/, "");

const filterTable = (group: string) => ({
  head: ["Filter", "What stays", "Meaning"],
  rows: FILTERS[group].map(([filter, stays, meaning]) => [
    code(filter),
    stays.join(", "),
    meaning,
  ]),
});

export const FILTER_PARTS: HelpPart[] = [
  {
    id: "filter",
    title: "Filters: how they work",
    intro:
      "A filter describes the documents that **stay**. All others are out of reach for the roles of the rule. **Say what they may see, not what you want to hide.**",
    examples: [
      {
        title: "The smallest filter: a field, an operator, a value",
        code: { status: { equals: "open" } },
      },
    ],
    points: [
      "**Curly brackets twice:** the outer ones around the whole filter, the inner ones around the operator and its value.",
      "**The field** has its name in the API, such as `validUntil`, not the label in the form. You see it in the custom entity, or in the answer of `/api/<collection>?limit=1`.",
      "**Texts and dates** are in double quotes, numbers and `true` or `false` aren't.",
      "**For a choice,** use its value, not its label.",
    ],
  },
  {
    id: "effects",
    title: "What people notice",
    table: {
      head: ["Operation of the rule", "Documents that don't match the filter"],
      rows: [
        [
          "`read`",
          "They are missing in lists, in searches and in the API, without a hint. Their address answers “not found”",
        ],
        [
          "`update`",
          "They can be read, but not saved: “not allowed”. What counts is the document **before** the change: somebody who may change only open documents can still close one",
        ],
        ["`delete`", "They can't be deleted: “not allowed”"],
        ["`read versions`", "Their history is missing"],
      ],
    },
    points: [
      "**A rule is about one operation.** If people shouldn't see a document, they usually shouldn't change or delete it either: make one rule each for `read`, `update` and `delete`. With `read` alone, somebody who knows the ID can still change it through the API.",
      "**Creating** can't be filtered, only denied. A single **field** can't be filtered either, only denied.",
    ],
  },
  {
    id: "filter-values",
    title: "Filters by value, with their effect",
    intro: "These four documents are in the collection of the examples:",
    table: {
      head: FILTER_FIELDS.map(({ name }) => `\`${name}\``),
      rows: FILTER_DOCUMENTS.map((doc) =>
        FILTER_FIELDS.map(({ name }) => shown(doc[name])),
      ),
    },
    points: [
      "“Old note” has only a name. Such documents are the usual reason why a filter does something unexpected.",
    ],
  },
  {
    id: "filter-operators",
    title: "Compare values",
    table: filterTable("values"),
  },
  {
    id: "filter-empty",
    title: "Empty fields and boxes",
    table: filterTable("empty"),
    points: [
      "A box that nobody touched can be without a value, above all in documents that are older than the field.",
    ],
  },
  {
    id: "filter-inside",
    title: "Groups, lists, dates and links",
    table: filterTable("inside"),
    points: [
      '**A link to another document:** compare its ID, `{ "supplier": { "equals": "6b33…" } }`, or a field of the other document, `{ "supplier.country": { "equals": "it" } }`.',
      "**A field with languages:** write the language, such as `title.en`.",
      '**Drafts:** `{ "_status": { "equals": "published" } }`, in collections with drafts.',
    ],
  },
  {
    id: "filter-several",
    title: "Several conditions",
    table: filterTable("several"),
  },
  {
    id: "filter-examples",
    title: "Whole rules to copy",
    examples: [
      {
        title:
          "Sales sees only its own area, and nobody else is concerned. Make the same rule for `update` and `delete`",
        code: {
          description: "Sales sees only documents of sales",
          collectionSlug: "documents",
          operation: "read",
          roles: ["sales"],
          effect: "filter",
          where: { areas: { equals: "sales" } },
        },
      },
      {
        title:
          "Everybody except administrators, visitors too, sees only what isn't secret: leave **Roles** empty",
        code: {
          description: "Secret documents are for administrators",
          collectionSlug: "documents",
          operation: "read",
          roles: [],
          effect: "filter",
          where: { secret: { not_equals: true } },
        },
      },
      {
        title: "Editors don't change closed documents any more",
        code: {
          description: "Closed documents stay as they are",
          collectionSlug: "documents",
          operation: "update",
          roles: ["editor"],
          effect: "filter",
          where: { status: { not_equals: "closed" } },
        },
      },
      {
        title: "The history too: the paths begin with `version`",
        code: {
          description: "No history of secret documents",
          collectionSlug: "documents",
          operation: "readVersions",
          roles: ["editor"],
          effect: "filter",
          where: { "version.secret": { not_equals: true } },
        },
      },
    ],
  },
  {
    id: "filter-mistakes",
    title: "Mistakes in filters",
    intro: "Mzinga refuses these when you save the rule:",
    table: {
      head: ["Wrong", "Why", "Correct"],
      rows: WRONG_FILTERS.map(([wrong, why, right]) => [
        code(wrong),
        why,
        code(right),
      ]),
    },
    headings: { points: "Mzinga can't notice these" },
    points: [
      "**A value with a mistake,** such as `opne`: no document matches, and people see an empty list.",
      '**The filter says what to hide.** If editors shouldn\'t see secret documents, `{ "secret": { "equals": true } }` does the opposite: they see only the secret ones.',
      "**“Their own documents” or “this month”** isn't possible: a filter has only fixed values. In a custom entity, write a function in `safeAccess` instead.",
    ],
  },
  {
    id: "filter-check",
    title: "Check a rule before you trust it",
    steps: [
      "Click **Preview the effect** in the form: the cells of the roles that you chose must say “filtered”.",
      "Try the filter without a rule: open the list of the collection as an administrator and set the same condition under **Filters**. You see the documents that will stay.",
      "Save the rule. Then log in as a person with this role, for example in a private window, and look at the list. As an administrator you never see an effect.",
    ],
  },
];
