import { CONNECTORS } from "../../pipelines/connectors";
import {
  DEFAULT_AI_TOKENS,
  DEFAULT_MAX_PAGES,
  MAX_ITEMS,
  MAX_ITEMS_AT_ONCE,
  MAX_ITEM_STEPS,
  MAX_PUBLICATIONS,
  MAX_STEPS,
} from "../../pipelines/PipelineModel";
import type { HelpContent, HelpPart } from "../HelpHtml";

/**
 * Whole pipelines. The unit tests check each one with the rules of the form
 * and build its flow for Kestra.
 */
export const PIPELINE_SAMPLES: Record<
  string,
  {
    title: string;
    what: string;
    before: string[];
    how: string[];
    pipeline: Record<string, any>;
  }
> = {
  translate: {
    title: "Translate stories automatically",
    what: "Somebody saves the English text of a story. A few moments later there are drafts in Italian and German, and an email asks a person to read and publish them.",
    before: [
      "A credential of type **DeepL**, here `deepl`, or an AI provider. For the email, a mail server, here `mail`.",
      "The API client **Kestra pipelines** may change stories: give it a role with **Can create, edit and delete content** in Admin > API clients.",
      "The languages exist in your Mzinga. The samples use `en`, `it` and `de`: write yours as the form shows them.",
    ],
    how: [
      "**Trigger:** **Languages** `en` is important. The pipeline starts only when an English text was saved, not when somebody corrects the Italian one.",
      "**From** and **To:** the translation goes from English to the other two. **Document** is empty: it is the story of the event.",
      "**Save as** Draft: a machine makes mistakes, so a person reads the text first. In the story, they switch to the language, correct it and click **Publish**. Choose **Published** only if nobody has to read it.",
      "**Only what changed** is translated again. **A text that a person corrected stays,** unless you turn on **Replace corrections too**.",
      "**Publication:** the email has the title of the story and a link to it. Replace the address of the backoffice with yours.",
      "**For another collection,** change both collections, in the trigger and in the step. Its text fields need `localized`.",
    ],
    pipeline: {
      name: "Translate stories",
      enabled: true,
      trigger: {
        type: "event",
        collectionSlug: "stories",
        operations: ["create", "update"],
        languages: ["en"],
      },
      steps: [
        {
          blockType: "translate",
          name: "Italian and German",
          collectionSlug: "stories",
          from: "en",
          to: ["it", "de"],
          credential: "deepl",
          saveAs: "draft",
        },
      ],
      publications: [
        {
          blockType: "email",
          to: ["editors@example.com"],
          credential: "mail",
          format: "text",
          message:
            '{ "subject": "Please read: " & input.data.doc.title, "body": "New translations are waiting: https://tenant.example.com/admin/collections/stories/" & input.data.doc.id }',
        },
      ],
      onError: { emails: ["admin@example.com"], credential: "mail" },
    },
  },
  jira: {
    title: "Copy issues from Jira every night",
    what: "Every night, the issues that changed in the last two days are written into the custom entity `issues`. New ones are created, known ones updated.",
    before: [
      "The credential `jira`, see **Pipeline credentials**.",
      'A custom entity `issues` with the text fields `key`, `title` and `status`, `"custom": { "externalIdField": "key" }`, and the role `integration` in `create`, `read` and `update`.',
    ],
    how: [
      "**Schedule** `0 2 * * *` is every day at 02:00, in the time zone that you give.",
      "**Two days** instead of one: if a night fails, the next one catches up. An issue that comes twice is only updated, because `key` finds it.",
      "**The transformation** makes one record for each issue. The square brackets around it make a list even when there is only one issue.",
    ],
    pipeline: {
      name: "Issues from Jira",
      enabled: true,
      trigger: {
        type: "schedule",
        schedule: "0 2 * * *",
        timezone: "Europe/Rome",
      },
      steps: [
        {
          blockType: "connector",
          name: "Changed issues",
          system: "jira",
          operation: "findIssues",
          url: "https://example.atlassian.net",
          credential: "jira",
          values: {
            jql: "project = ABC AND updated >= -2d ORDER BY key",
            fields: "summary, status",
          },
        },
        {
          blockType: "jsonata",
          name: "As records",
          expression:
            '[response.body.{ "key": key, "title": fields.summary, "status": fields.status.name }]',
        },
      ],
      publications: [
        {
          blockType: "mzinga",
          collectionSlug: "issues",
          findBy: "externalId",
        },
      ],
    },
  },
  support: {
    title: "Sort a message with AI, open a ticket and tell the team",
    what: "A new message from a form is sorted by an AI model. It becomes an issue in Jira with the right label, the number is stored in the message, and the team reads about it in Teams.",
    before: [
      "The credentials `our-ai`, `jira` and `teams-channel`.",
      "A custom entity `messages` with the fields `subject`, `text` and `ticket`. The role `integration` may update it.",
    ],
    how: [
      "**Condition:** messages without a text don't start a run.",
      "**The AI step** gets only the text, and must answer with one of three words.",
      "**The Jira step** gets the answer in `answer`, and what the AI step got in `input`. The message is therefore in `input.data.doc`.",
      "**The transformation** keeps only what the two publications need: the ID of the message and the number of the ticket.",
      "**The first publication** finds the message by its Mzinga ID and changes only `ticket`. This doesn't start the pipeline again.",
    ],
    pipeline: {
      name: "Messages to Jira",
      enabled: true,
      trigger: {
        type: "event",
        collectionSlug: "messages",
        operations: ["create"],
        condition: '$exists(data.doc.text) and data.doc.text != ""',
      },
      steps: [
        {
          blockType: "ai",
          name: "What is it about?",
          task: "classify",
          credential: "our-ai",
          input: "data.doc.text",
          classes: ["order", "complaint", "question"],
        },
        {
          blockType: "connector",
          name: "Ticket",
          system: "jira",
          operation: "createIssue",
          url: "https://example.atlassian.net",
          credential: "jira",
          values: {
            project: "HELP",
            type: "Task",
            summary: { jsonata: "input.data.doc.subject" },
            description: { jsonata: "input.data.doc.text" },
            labels: { jsonata: "answer" },
          },
        },
        {
          blockType: "jsonata",
          name: "What we keep",
          expression:
            '{ "id": input.input.data.doc.id, "ticket": response.body.key }',
        },
      ],
      publications: [
        { blockType: "mzinga", collectionSlug: "messages", findBy: "id" },
        {
          blockType: "connector",
          system: "teamsSend",
          operation: "sendMessage",
          url: "https://example.environment.api.powerplatform.com/powerautomate/automations/direct/workflows/0123456789abcdef/triggers/manual/paths/invoke?api-version=1",
          credential: "teams-channel",
          values: {
            title: "New message",
            text: {
              jsonata:
                '"Ticket [" & ticket & "](https://example.atlassian.net/browse/" & ticket & ")"',
            },
          },
        },
      ],
    },
  },
  github: {
    title: "Open an issue in GitHub from a document",
    what: "An idea with the status “accepted” becomes an issue in GitHub.",
    before: [
      "The credential `github`.",
      "A custom entity `ideas` with `title`, `text` and a choice `status`.",
    ],
    how: [
      "**Condition:** the status is accepted **now** and wasn't before. Without the second part, every later save would open another issue.",
      "No step is needed: the publication reads the fields of the document directly.",
      "**Address** is empty: github.com.",
    ],
    pipeline: {
      name: "Ideas to GitHub",
      enabled: true,
      trigger: {
        type: "event",
        collectionSlug: "ideas",
        operations: ["create", "update"],
        condition:
          'data.doc.status = "accepted" and $not(data.previousDoc.status = "accepted")',
      },
      steps: [],
      publications: [
        {
          blockType: "connector",
          system: "github",
          operation: "createIssue",
          credential: "github",
          values: {
            owner: "example-org",
            repository: "example-app",
            title: { jsonata: "data.doc.title" },
            text: { jsonata: "data.doc.text" },
            labels: "idea, mzinga",
          },
        },
      ],
    },
  },
  api: {
    title: "Ask one API, send the answer to another",
    what: "For a new customer, the pipeline reads the company from a register and sends the complete record to the ERP.",
    before: [
      "The credentials `registry` and `erp-key` for the two servers. If a server wants a user name and password first and gives a token, use a credential of type **Login request**: no extra step is needed.",
    ],
    how: [
      "**Variable parts** of the first call add the VAT number to the address: `/companies/IT01234567890`.",
      "**Accepted statuses** `404`: a company that isn't in the register doesn't stop the run. The next step then has to live without its data.",
      "**The transformation** takes the customer from `input` and the company from `response.body`.",
      "**Body of the publication:** empty variable parts mean that the result of the last step is sent as JSON.",
    ],
    pipeline: {
      name: "Customers to the ERP",
      enabled: true,
      trigger: {
        type: "event",
        collectionSlug: "customers",
        operations: ["create"],
      },
      steps: [
        {
          blockType: "http",
          name: "Company",
          url: "https://registry.example.com/companies",
          method: "GET",
          credential: "registry",
          request: '{ "path": "/" & data.doc.vatNumber }',
          responseFormat: "json",
          acceptStatuses: [404],
        },
        {
          blockType: "jsonata",
          name: "Record for the ERP",
          expression:
            '{ "code": input.data.doc.id, "name": input.data.doc.name, "city": response.status = 200 ? response.body.city : null }',
        },
      ],
      publications: [
        {
          blockType: "http",
          url: "https://erp.example.com/api/customers",
          method: "POST",
          headers: [{ name: "Accept-Language", value: "en" }],
          credential: "erp-key",
          contentType: "application/json",
        },
      ],
    },
  },
  files: {
    title: "Read CSV files from a bucket",
    what: "Every hour, the CSV files in a folder become records of the collection `orders`, and each file is deleted when it was read.",
    before: [
      "The credential `aws-reports` with the bucket.",
      "A custom entity `orders` with an external ID, and the columns of the file as fields.",
    ],
    how: [
      "**List files** gives `found`. **For each item** runs its steps for every file.",
      "Inside it, **Read a file** takes the name from the item, so its fields stay empty. **Read the content** makes a list of rows.",
      "**All rows** joins the rows of all files. The two deletions come last, after the content was read.",
      "The files are deleted **before** the records are written. If you can't lose one, leave out the last step and let a rule of the bucket delete old files.",
    ],
    pipeline: {
      name: "Orders from files",
      enabled: true,
      trigger: { type: "schedule", schedule: "0 * * * *", timezone: "UTC" },
      steps: [
        {
          blockType: "storage",
          name: "Look for files",
          task: "list",
          credential: "aws-reports",
          bucket: "example-reports",
          prefix: '"incoming/"',
        },
        {
          blockType: "forEach",
          name: "Each file",
          items: "found",
          onItemError: "stop",
          steps: [
            {
              blockType: "storage",
              name: "Take it",
              task: "read",
              credential: "aws-reports",
              bucket: "example-reports",
            },
            {
              blockType: "file",
              name: "Read it",
              task: "read",
              readFormat: "csv",
              separator: "semicolon",
            },
          ],
        },
        {
          blockType: "jsonata",
          name: "All rows",
          expression: "[results.content]",
        },
      ],
      publications: [
        { blockType: "mzinga", collectionSlug: "orders", findBy: "externalId" },
      ],
    },
  },
};

const sampleParts = (): HelpPart[] =>
  Object.entries(PIPELINE_SAMPLES).map(
    ([id, { title, what, before, how, pipeline }]) => ({
      id: `sample-${id}`,
      title: `Sample: ${title.charAt(0).toLowerCase()}${title.slice(1)}`,
      intro: what,
      steps: before,
      headings: { steps: "You need", points: "How it works" },
      points: how,
      examples: [{ title: "The fields of the form, as JSON", code: pipeline }],
    }),
  );

export const PIPELINES_HELP: HelpContent = {
  id: "pipelines",
  intro:
    "A pipeline does something by itself: when a document changes, at a certain time, or when a message arrives. It can fetch and change data, translate, ask an AI model, and write into Mzinga or another system. This page explains every part of the form and has whole samples to start from.",
  related: [
    "pipeline-credentials",
    "jsonata",
    "custom-entities",
    "api-clients",
  ],
  parts: [
    {
      id: "idea",
      title: "How a pipeline works",
      points: [
        "**The trigger** starts a run and gives the first data, for example the document that was saved.",
        "**Steps** run one after the other. Each gets the result of the one before.",
        "**Publications** send the result of the last step somewhere. They all get the same, and one that fails doesn't stop the others.",
        "**Credentials** hold passwords and keys. A pipeline only names them.",
        "**JSONata** is a small language to pick and change data. Many fields use it. Its own help page has samples, and **Try it** under each field shows the result without calling anything.",
      ],
    },
    {
      id: "first",
      title: "Your first pipeline, step by step",
      steps: [
        "Create the **credential** for the other system first, see the help of **Pipeline credentials**.",
        "In **Pipelines**, click **Create New** and enter a name.",
        "Choose the **trigger**.",
        "Add **one** step that only reads. Turn on **Enabled** and save: only an enabled pipeline can run, but from now on real events start it too. **State in Kestra** must say that it is active. If it says error, the reason is next to it.",
        "Click **Run now** under **Runs**, enter a sample of the event, and open **Details** to see what the step returned.",
        "Add the next step. You now know which data it gets. Save, and run it again.",
        "Add the **publications**, and an address under **When a run fails**.",
        "Make a last run, and look at the result in the other system.",
      ],
    },
    {
      id: "trigger",
      title: "Trigger: what starts it",
      table: {
        head: ["Type", "Settings", "What the first step gets"],
        rows: [
          [
            "**Mzinga event**",
            "Collection; operations: create, update, delete; languages; also start on its own changes",
            "`data.doc` (the document now), `data.previousDoc` (before), `data.operation`, `locale` (the language that was saved)",
          ],
          [
            "**Schedule**",
            "Five fields: minute, hour, day of the month, month, day of the week. `0 2 * * *` is every day at 02:00. And a time zone such as `Europe/Rome`",
            "`scheduledAt`",
          ],
          [
            "**AMQP queue**",
            "Queue and credential (RabbitMQ)",
            "The message, which must be JSON",
          ],
          [
            "**Kafka topic**",
            "Topic and credential",
            "The message, which must be JSON",
          ],
        ],
      },
      points: [
        '**Only when:** JSONata that must be true, or the run ends at once. For example `data.doc.status = "active"`.',
        "**Languages:** the pipeline starts only when a text in one of them was saved. Empty: any language.",
        "**Its own changes** don't start a pipeline again, unless you turn that on. Changes of other pipelines do.",
        "**When another system should start it:** let its webhook create documents of a custom entity, and use an event of that entity.",
      ],
    },
    {
      id: "steps",
      title: "Steps",
      intro: `Up to ${MAX_STEPS}. What a step returns is what the next one gets:`,
      table: {
        head: ["Step", "What it does", "It returns"],
        rows: [
          [
            "**Transformation**",
            "Changes data with JSONata",
            "What the expression gives",
          ],
          [
            "**API call**",
            "Calls any HTTP API",
            "`input` and `response` with `status`, `headers`, `body`",
          ],
          [
            "**Work tool**",
            "The same for systems that Mzinga knows, with fields to fill in",
            "`input` and `response`",
          ],
          [
            "**AI**",
            "Asks, classifies or extracts",
            "`input`, `answer`, `model`, `tokens`",
          ],
          [
            "**File**",
            "Takes, creates, reads, saves or zips files",
            "`input`, and `file`, `content`, `saved`, `html` or `files`",
          ],
          [
            "**Cloud storage**",
            "Lists, reads, writes, deletes files",
            "`input`, and `found`, `file`, `stored` or `deleted`",
          ],
          [
            "**Data lake**",
            "Runs SQL, loads rows",
            "`input`, and `rows`, `file`, `changed` or `loaded`",
          ],
          [
            "**Translation**",
            "Writes a document in other languages",
            "`input` and `translations`",
          ],
          [
            "**For each item**",
            "Runs its own steps for every item of a list",
            "`input`, `results`, `failed`",
          ],
        ],
      },
      points: [
        "**`input` is what the step got.** After two such steps, the event is in `input.input`: `input.input.data.doc.title`. A transformation in between keeps this short.",
        "**Only when:** every step can have a condition. If it isn't true, the step is skipped, and the next one gets what it got.",
      ],
    },
    {
      id: "http",
      title: "API call",
      table: {
        head: ["Field", "What to enter"],
        rows: [
          [
            "**URL**",
            "The server and the part of the address that is always the same. No secrets",
          ],
          [
            "**Method**",
            "As the documentation of the API says: GET reads, POST creates, PUT and PATCH change, DELETE deletes",
          ],
          [
            "**Headers**",
            "Only fixed ones without a secret, such as `Accept-Language`. `Authorization` comes from the credential",
          ],
          [
            "**Credential**",
            "How to sign in. Its **Servers** must have the server of the URL",
          ],
          [
            "**Variable parts**",
            "JSONata with any of `path`, `query`, `headers` and `body`",
          ],
          [
            "**Content type of the body**",
            "Nearly always `application/json`. A form, XML, text or a file, if the API asks for it",
          ],
          ["**Response format**", "`json`, `text`, or a file"],
          [
            "**Accept statuses**",
            "Refusals from 400 to 499 that don't stop the run, for example `404` when there may be nothing",
          ],
          [
            "**All pages of a list**",
            "How the API says where the next page is. The answer is then one list with the items of all pages",
          ],
        ],
      },
      points: [
        "**From `curl` to the form:** `-X` is the method, `-H` a header, `-d` the body, `-u` the credential of type **User name and password**.",
        `**Pages:** GitHub and GitLab use the **Link header**, Microsoft an **address in the answer**, Jira a **cursor**, many others a **page number** or an **offset**. After ${DEFAULT_MAX_PAGES} pages the run fails, unless you allow more.`,
        "**Errors:** no answer and server errors (5xx) are tried again for about ten minutes. Refusals (4xx) stop the run.",
        "**The same request can come twice** after an error. The header `Idempotency-Key` is then the same, for APIs that know it.",
      ],
      examples: [
        {
          title: "Variable parts: address, parameters and body from the data",
          code: '{\n  "path": "/" & data.doc.code,\n  "query": { "notify": true },\n  "body": { "name": data.doc.name, "tags": data.doc.tags.name }\n}',
        },
        {
          title: "The next step reads the answer",
          code: '{ "code": input.data.doc.code, "number": response.body.number }',
        },
      ],
    },
    {
      id: "tools",
      title: "Work tools",
      intro:
        "Choose the system and the operation, and fill in the fields. Use these before an API call: address, headers, pages and errors are already right.",
      table: {
        head: ["System", "Address", "Operations"],
        rows: Object.values(CONNECTORS).map(
          ({ label, defaultUrl, urlHelp, operations }) => [
            `**${label}**`,
            defaultUrl && !/empty/i.test(urlHelp)
              ? `${urlHelp}. Usually empty`
              : urlHelp,
            Object.values(operations)
              .map((o) => o.label)
              .join("; "),
          ],
        ),
      },
      points: [
        "**Each value** is a fixed text or, when you switch it, JSONata: `data.doc.title` takes the title from the event.",
        "**How to sign in** to each system is in the help of **Pipeline credentials**.",
        "**Prefer “Create or change”** to “Create” where a system has it: a run that is repeated then doesn't make a second record.",
        "**For anything else** that these systems can do, use an **API call** with the same credential.",
      ],
    },
    {
      id: "ai",
      title: "AI",
      table: {
        head: ["Task", "You give", "`answer` is"],
        rows: [
          ["**Ask**", "Instructions, in plain words", "A text"],
          [
            "**Classify**",
            "A list of classes",
            "One of them, or the run fails",
          ],
          [
            "**Extract**",
            "A list of fields, each with a description",
            "An object with these fields. `null` where the AI found nothing",
          ],
        ],
      },
      points: [
        "**Text:** what the AI works on, for example `data.doc.text`. Send only what it needs: the text goes to the provider.",
        `**Longest answer:** ${DEFAULT_AI_TOKENS} tokens, about ${Math.round((DEFAULT_AI_TOKENS * 0.75) / 500) * 500} words, unless you change it.`,
        "**An AI can be wrong.** Let a person look at what matters.",
      ],
    },
    {
      id: "translation",
      title: "Translation",
      table: {
        head: ["Field", "What to enter"],
        rows: [
          [
            "**Collection, document**",
            "The collection of the document. Document empty: the one of the event",
          ],
          [
            "**From, to**",
            "One language, and the ones to write. Choose the same first language in the trigger",
          ],
          ["**Credential**", "DeepL, or an AI provider"],
          [
            "**Fields**",
            "Empty: every text that has languages. Or only some, such as `title`",
          ],
          [
            "**Save as**",
            "**Draft**, for a person to publish; **Published**; or **As it is now**",
          ],
          [
            "**Replace corrections too**",
            "Off: what a person wrote or corrected in the other language stays",
          ],
          [
            "**Style**",
            "DeepL: formal or informal, and a glossary. AI: a model and instructions, such as “Don't translate product names”",
          ],
        ],
      },
      points: ["The whole workflow is in the first sample below."],
    },
    {
      id: "files",
      title: "Files, cloud storage and data lakes",
      points: [
        "**A file** goes from step to step as `file`, with `name`, `type` and `size`. It is deleted with the run: save it to Mzinga or to a storage if you need it.",
        "**CSV, Excel, Parquet:** each row is an object, and the first row has the names of the fields.",
        "**Cloud storage:** the credential says which cloud and which buckets.",
        "**SQL:** write `:name` where a value goes, and give the values as JSONata. Never join the value into the SQL yourself.",
      ],
      examples: [
        {
          title: "SQL",
          code: "SELECT id, total FROM orders WHERE customer = :customer ORDER BY id LIMIT 100",
        },
        { title: "Its values", code: '{ "customer": data.doc.code }' },
      ],
    },
    {
      id: "each",
      title: "For each item",
      points: [
        `**List:** JSONata that returns the list, for example \`response.body\`. At most ${MAX_ITEMS} items. Its steps, up to ${MAX_ITEM_STEPS}, get one item each.`,
        `**Items at the same time:** up to ${MAX_ITEMS_AT_ONCE}. Take fewer, or add a pause, when a server limits its calls (\`429\`).`,
        "**When an item fails:** stop the run, or go on with the others. The failed ones are then in `failed`.",
        "**Not needed to write many records into Mzinga:** one publication takes a whole list.",
      ],
    },
    {
      id: "publications",
      title: "Publications: where the result goes",
      intro: `Up to ${MAX_PUBLICATIONS}. Not needed when a step already does the work.`,
      table: {
        head: ["Publication", "What it needs"],
        rows: [
          [
            "**Mzinga collection**",
            "**By external ID:** creates or changes a record. The collection needs `externalIdField`, and the result has that field. **By Mzinga ID:** only changes; the result has `id`. The result is one record or a list",
          ],
          ["**HTTP request**", "The same fields as an API call"],
          ["**Work tool**", "The same fields as the step"],
          [
            "**AMQP or Kafka message**",
            "Exchange and routing key, or topic, and a credential",
          ],
          [
            "**Email**",
            "Recipients, subject and a mail server. The message can have a subject and a body from the data, and attachments",
          ],
        ],
      },
      points: [
        "**Rights in Mzinga:** pipelines write as the API client **Kestra pipelines**, with the role `integration`. The collection must allow this role to create and update, or to do what you need.",
        "**Language:** with a language, only the texts of that language change.",
        "**Save as,** with drafts: a draft for a person, or published at once.",
      ],
    },
    ...sampleParts(),
    {
      id: "runs",
      title: "Runs: see what happened",
      points: [
        "**Details** shows each step with its result, and the message of the one that failed.",
        "**Run now** starts a run by hand. The pipeline must be enabled. **Run again** repeats one with the same data and the pipeline as it is now, for example after a correction.",
        "**Both are real runs:** they write, send and create.",
        "Runs are kept for a time, 30 days if nobody changed it, with the data that went through them.",
        "**Who can do it:** administrators and `pipelines-admin` with all pipelines, people with a role that **Can define pipelines** with their own.",
      ],
    },
    {
      id: "problems",
      title: "Problems",
      table: {
        head: ["What you see", "Reason and remedy"],
        rows: [
          [
            "Nothing starts",
            "Is it enabled, and active in Kestra? Did you choose the right operation and language? Is the condition true for this document?",
          ],
          [
            "State: error",
            "The reason is next to it, often a credential that is missing or doesn't fit",
          ],
          [
            "`401` or `403` in a step",
            "The credential. See **Problems** in the help of **Pipeline credentials**",
          ],
          [
            "`403` when writing into Mzinga",
            "The role of **Kestra pipelines** may not do this in the collection",
          ],
          [
            "A field is empty in the result",
            "The path is wrong. Look in **Details** at what the step before returned, and use **Try it**",
          ],
          [
            "“… is empty” in a work tool",
            "The JSONata of a required field found nothing",
          ],
          [
            "A list has only one item, or isn't a list",
            "JSONata turns a list with one item into the item. Put square brackets around the expression",
          ],
          [
            "Records are created twice",
            "Use an external ID, or “Create or change”",
          ],
          [
            "It starts again and again",
            "Two pipelines start each other. Add a condition. Mzinga stops them after five rounds",
          ],
        ],
      },
    },
  ],
};
