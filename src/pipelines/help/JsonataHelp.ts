/**
 * The help page for JSONata (K39): what pipelines need of the language, each
 * point with an input, an expression and its result. The unit tests run every
 * sample, so the page stays right.
 */
export type HelpSample = {
  text: string;
  input: unknown;
  expression: string;
  /** Undefined: the expression finds nothing. */
  result?: unknown;
};
export type HelpSection = {
  id: string;
  title: string;
  /** Plain text; `code` between backticks. */
  text: string[];
  samples: HelpSample[];
};

const EVENT = {
  subject: "contacts/65a",
  data: {
    operation: "update",
    doc: { id: "65a", name: "Ann", email: "ANN@EXAMPLE.COM ", city: null },
    previousDoc: { id: "65a", name: "Anne" },
  },
};
const ORDER = {
  number: "A-7",
  date: "2027-01-15",
  lines: [
    { product: "Pen", quantity: 3, price: 1.5 },
    { product: "Book", quantity: 1, price: 12 },
    { product: "Ink", quantity: 2, price: 4 },
  ],
};
const ANSWER = {
  input: { code: "C-1" },
  response: {
    status: 200,
    headers: { "x-token": "abc" },
    body: { token: "t-9", customer: { level: "gold" } },
  },
};

export const JSONATA_HELP: HelpSection[] = [
  {
    id: "input",
    title: "What an expression gets",
    text: [
      "An expression reads JSON and returns JSON. The first step gets what started the pipeline, every other step gets the result of the step before.",
      "Event: `data.doc` is the record, `data.previousDoc` the record before the change, `data.operation` is create, update or delete.",
      "Schedule: `scheduledAt`. Queue or topic: the message.",
      "After an API call or a work tool: `response.body`, `response.status`, `response.headers` and, in `input`, what the step had got.",
      "Inside “For each”: one item of the list. After it: `results`, `failed` and `input`.",
    ],
    samples: [
      {
        text: "A field of the record",
        input: EVENT,
        expression: "data.doc.name",
        result: "Ann",
      },
      {
        text: "The answer of an API, with a value from before",
        input: ANSWER,
        expression:
          '{ "code": input.code, "level": response.body.customer.level }',
        result: { code: "C-1", level: "gold" },
      },
      {
        text: "Everything, unchanged",
        input: { a: 1 },
        expression: "$",
        result: { a: 1 },
      },
    ],
  },
  {
    id: "objects",
    title: "Make an object",
    text: [
      "Write the names in quotes and the values as expressions.",
      "Put a space after the first brace: two braces together are refused.",
      "A name with a space or a dash goes between backquotes.",
    ],
    samples: [
      {
        text: "New names for fields",
        input: EVENT,
        expression: '{ "code": data.doc.id, "fullName": data.doc.name }',
        result: { code: "65a", fullName: "Ann" },
      },
      {
        text: "All fields, with one changed",
        input: { name: "Ann", city: "Rome" },
        expression: '$merge([$, { "city": "Milan" }])',
        result: { name: "Ann", city: "Milan" },
      },
      {
        text: "A name with a dash",
        input: ANSWER,
        expression: "response.headers.`x-token`",
        result: "abc",
      },
    ],
  },
  {
    id: "text",
    title: "Text",
    text: [
      "`&` joins texts, and turns numbers into text.",
      "Fixed text goes between quotes, single or double.",
    ],
    samples: [
      {
        text: "Join",
        input: ORDER,
        expression: '"Order " & number & " has " & $count(lines) & " lines"',
        result: "Order A-7 has 3 lines",
      },
      {
        text: "Lower case, without spaces around",
        input: EVENT,
        expression: "$lowercase($trim(data.doc.email))",
        result: "ann@example.com",
      },
      {
        text: "A part, a search, a replacement",
        input: { code: "IT-001" },
        expression:
          '{ "country": $substring(code, 0, 2), "isItaly": $contains(code, "IT-"), "plain": $replace(code, "-", "") }',
        result: { country: "IT", isItaly: true, plain: "IT001" },
      },
      {
        text: "Text to list, list to text",
        input: { tags: "a, b" },
        expression: '$join($split(tags, ", "), ";")',
        result: "a;b",
      },
    ],
  },
  {
    id: "numbers",
    title: "Numbers and dates",
    text: [
      "`+ - * /` calculate. `$number` turns text into a number.",
      "Dates are text, such as 2027-01-15T09:30:00.000Z. `$now()` is the time of the run. `$toMillis` and `$fromMillis` turn them into milliseconds and back, to calculate.",
    ],
    samples: [
      {
        text: "A total",
        input: ORDER,
        expression: "$sum(lines.(quantity * price))",
        result: 24.5,
      },
      {
        text: "Round to two decimals",
        input: { value: "12.3456" },
        expression: "$round($number(value), 2)",
        result: 12.35,
      },
      {
        text: "Thirty days later",
        input: ORDER,
        expression:
          '$fromMillis($toMillis(date) + 30 * 86400000, "[Y0001]-[M01]-[D01]")',
        result: "2027-02-14",
      },
      {
        text: "Another way to write a date",
        input: ORDER,
        expression: '$fromMillis($toMillis(date), "[D01]/[M01]/[Y0001]")',
        result: "15/01/2027",
      },
    ],
  },
  {
    id: "conditions",
    title: "Conditions",
    text: [
      "`=` and `!=` compare, `and`, `or` and `$not()` combine. There is no `==`.",
      "“Only when” needs an expression that is true. Anything else counts as no.",
      "`a ? b : c` chooses between two values.",
    ],
    samples: [
      {
        text: "Only when the name changed",
        input: EVENT,
        expression: "data.doc.name != data.previousDoc.name",
        result: true,
      },
      {
        text: "One of several values",
        input: { status: "open" },
        expression: 'status in ["open", "waiting"]',
        result: true,
      },
      {
        text: "Choose a value",
        input: ORDER,
        expression: '$sum(lines.quantity) > 5 ? "large" : "small"',
        result: "large",
      },
      {
        text: "Is the field there?",
        input: { name: "Ann" },
        expression: "$exists(email)",
        result: false,
      },
    ],
  },
  {
    id: "lists",
    title: "Lists",
    text: [
      "A path goes through every item: `lines.product` is the list of all products.",
      "`[…]` after a list chooses items: a number is a position, from 0; a comparison is a filter.",
      "A result with one item becomes the item itself. Write `[…]` around the expression when you always need a list.",
    ],
    samples: [
      {
        text: "One field of all items",
        input: ORDER,
        expression: "lines.product",
        result: ["Pen", "Book", "Ink"],
      },
      {
        text: "A new object for each item",
        input: ORDER,
        expression: '[lines.{ "name": product, "total": quantity * price }]',
        result: [
          { name: "Pen", total: 4.5 },
          { name: "Book", total: 12 },
          { name: "Ink", total: 8 },
        ],
      },
      {
        text: "Only some items, always as a list",
        input: ORDER,
        expression: "[lines[price > 10].product]",
        result: ["Book"],
      },
      {
        text: "The first, the last",
        input: ORDER,
        expression: '{ "first": lines[0].product, "last": lines[-1].product }',
        result: { first: "Pen", last: "Ink" },
      },
      {
        text: "In order of price",
        input: ORDER,
        expression: "lines^(price).product",
        result: ["Pen", "Ink", "Book"],
      },
      {
        text: "A value from outside the list, for each item",
        input: ORDER,
        expression:
          '( $order := number; [lines.{ "order": $order, "product": product }] )',
        result: [
          { order: "A-7", product: "Pen" },
          { order: "A-7", product: "Book" },
          { order: "A-7", product: "Ink" },
        ],
      },
    ],
  },
  {
    id: "empty",
    title: "Empty and missing values",
    text: [
      "A field that doesn't exist is no error: the result is nothing, and an object leaves the name out.",
      "`null` is a value of its own, so `$exists` is true for it.",
    ],
    samples: [
      {
        text: "A missing field is left out",
        input: { name: "Ann" },
        expression: '{ "name": name, "email": email }',
        result: { name: "Ann" },
      },
      {
        text: "Another value when it is missing, empty or null",
        input: EVENT,
        expression: 'data.doc.city ? data.doc.city : "unknown"',
        result: "unknown",
      },
      {
        text: "Nothing is found",
        input: { name: "Ann" },
        expression: "surname",
      },
    ],
  },
  {
    id: "requests",
    title: "Variable parts of a request",
    text: [
      "In an API call, return an object with any of `path`, `query`, `headers` and `body`. The path is added to the URL of the step.",
      "Use `$encodeUrlComponent` for values in the path.",
      "Without variable parts, the body is all that the step gets.",
    ],
    samples: [
      {
        text: "Update a customer",
        input: { code: "A 7", name: "Ann" },
        expression:
          '{ "path": "/" & $encodeUrlComponent(code), "body": { "name": name } }',
        result: { path: "/A%207", body: { name: "Ann" } },
      },
      {
        text: "The token of an earlier answer",
        input: ANSWER,
        expression:
          '{ "headers": { "Authorization": "Bearer " & response.body.token }, "query": { "level": "gold" } }',
        result: {
          headers: { Authorization: "Bearer t-9" },
          query: { level: "gold" },
        },
      },
    ],
  },
  {
    id: "steps",
    title: "Longer expressions",
    text: [
      "Between parentheses, `:=` gives a value a name that starts with `$`. Expressions are separated by `;`, and the last one is the result.",
      "`/* … */` is a comment.",
    ],
    samples: [
      {
        text: "Calculate once, use twice",
        input: ORDER,
        expression:
          '(\n  /* without tax */\n  $net := $sum(lines.(quantity * price));\n  { "net": $net, "gross": $round($net * 1.22, 2) }\n)',
        result: { net: 24.5, gross: 29.89 },
      },
    ],
  },
];

export const COMMON_MISTAKES: [string, string][] = [
  [
    "Two braces together",
    "Write `{ {` with a space. Two together are refused.",
  ],
  ["`==`", "Comparing is a single `=`."],
  [
    "“Attempted to invoke a non-function”",
    "The name after `$` isn't a function: check how it is written. Names are case-sensitive.",
  ],
  ["One item instead of a list", "Write `[` and `]` around the expression."],
  [
    "Dates as `[Y]`",
    "Write `[Y0001]`, `[M01]` and `[D01]`, or the parts have no zeros in front.",
  ],
];
