import { CustomEntityTemplates } from "../../statics/custom-entities";
import type { HelpContent } from "../HelpHtml";

/**
 * The syntax of a definition and when it needs a restart. The unit tests save
 * and load every sample, so the page stays right.
 */

/** One field of each type: `[type, what it holds, its own settings, sample]`. */
export const FIELD_TYPES: [string, string, string, Record<string, unknown>][] =
  [
    [
      "text",
      "One line of text",
      "`minLength`, `maxLength`; `hasMany` for a list of texts",
      { name: "sku", type: "text", maxLength: 40 },
    ],
    [
      "textarea",
      "Several lines of plain text",
      "`minLength`, `maxLength`",
      { name: "summary", type: "textarea", admin: { rows: 4 } },
    ],
    [
      "richText",
      "Formatted text. Mzinga adds `<name>Serialized` with the HTML",
      "None",
      { name: "body", type: "richText", localized: true },
    ],
    ["email", "An email address", "None", { name: "contact", type: "email" }],
    [
      "number",
      "A number",
      "`min`, `max`; `hasMany` for a list; `admin.step`",
      { name: "price", type: "number", min: 0, admin: { step: 0.01 } },
    ],
    [
      "checkbox",
      "`true` or `false`",
      "None",
      { name: "active", type: "checkbox", defaultValue: true },
    ],
    [
      "date",
      "A date, with or without a time, stored in UTC",
      "`admin.date.pickerAppearance`: `dayOnly`, `dayAndTime`, `timeOnly` or `monthOnly`",
      {
        name: "startsAt",
        type: "date",
        admin: { date: { pickerAppearance: "dayAndTime" } },
      },
    ],
    [
      "select",
      "One of a list of options, or several with `hasMany`",
      "`options` (required): texts, or objects with `label` and `value`",
      {
        name: "status",
        type: "select",
        defaultValue: "new",
        options: [
          { label: "New", value: "new" },
          { label: "Paid", value: "paid" },
        ],
      },
    ],
    [
      "radio",
      "One of a list of options, all in view",
      "`options`, as for `select`; `admin.layout`: `horizontal` or `vertical`",
      { name: "size", type: "radio", options: ["small", "large"] },
    ],
    [
      "relationship",
      "A link to a document of another collection",
      "`relationTo` (required): a slug, or a list of slugs; `hasMany`; `maxDepth`",
      { name: "tags", type: "relationship", relationTo: "tags", hasMany: true },
    ],
    [
      "upload",
      "A link to a file in a collection with uploads",
      "`relationTo` (required), for example `media`",
      { name: "cover", type: "upload", relationTo: "media" },
    ],
    [
      "group",
      "Fields that belong together, stored as an object",
      "`fields` (required)",
      {
        name: "address",
        type: "group",
        fields: [
          { name: "street", type: "text" },
          { name: "city", type: "text" },
        ],
      },
    ],
    [
      "array",
      "A list of rows with the same fields",
      "`fields` (required), `labels`, `minRows`, `maxRows`",
      {
        name: "lines",
        type: "array",
        labels: { singular: "Line", plural: "Lines" },
        fields: [
          { name: "product", type: "text", required: true },
          { name: "quantity", type: "number", defaultValue: 1 },
        ],
      },
    ],
    [
      "blocks",
      "A list in which each row chooses its own kind of block",
      "`blocks` (required): each with `slug` and `fields`; `minRows`, `maxRows`",
      {
        name: "content",
        type: "blocks",
        blocks: [
          {
            slug: "quote",
            fields: [{ name: "text", type: "textarea", required: true }],
          },
          {
            slug: "picture",
            fields: [{ name: "file", type: "upload", relationTo: "media" }],
          },
        ],
      },
    ],
    [
      "json",
      "Any JSON",
      "`jsonSchema`",
      { name: "settings", type: "json", defaultValue: {} },
    ],
    [
      "code",
      "Source code, with an editor",
      "`admin.language`",
      { name: "snippet", type: "code", admin: { language: "html" } },
    ],
    [
      "point",
      "A place on the map: longitude, latitude",
      "None",
      { name: "position", type: "point" },
    ],
    [
      "row",
      "Layout only: its fields stand side by side",
      "`fields`, each with `admin.width`. No `name`",
      {
        type: "row",
        fields: [
          { name: "firstName", type: "text", admin: { width: "50%" } },
          { name: "lastName", type: "text", admin: { width: "50%" } },
        ],
      },
    ],
    [
      "collapsible",
      "Layout only: a section that opens and closes",
      "`label` and `fields`. No `name`",
      {
        type: "collapsible",
        label: "More",
        fields: [{ name: "notes", type: "textarea" }],
      },
    ],
    [
      "tabs",
      "Layout: tabs. A tab with a `name` stores its fields in an object",
      "`tabs`: each with `label` or `name`, and `fields`",
      {
        type: "tabs",
        tabs: [
          { label: "Text", fields: [{ name: "intro", type: "textarea" }] },
          { name: "seo", fields: [{ name: "keywords", type: "text" }] },
        ],
      },
    ],
  ];

const PRODUCTS = {
  labels: {
    singular: { en: "Product", it: "Prodotto" },
    plural: { en: "Products", it: "Prodotti" },
  },
  admin: {
    useAsTitle: "name",
    group: "Shop",
    defaultColumns: ["name", "sku", "price"],
    listSearchableFields: ["name", "sku"],
  },
  accessByRoles: {
    read: ["admin", "editor", "integration"],
    create: ["admin", "integration"],
    update: ["admin", "editor", "integration"],
    delete: ["admin"],
  },
  fields: [
    { name: "name", type: "text", required: true, localized: true },
    { name: "sku", type: "text", required: true, unique: true },
    { name: "price", type: "number", min: 0 },
    { name: "supplier", type: "relationship", relationTo: "suppliers" },
  ],
};

/** Whole definitions, saved and loaded by the unit tests. */
export const DEFINITION_SAMPLES = {
  smallest: {
    admin: { useAsTitle: "name" },
    fields: [{ name: "name", type: "text" }],
  },
  products: PRODUCTS,
  functions: {
    safeAccess: {
      read: "({ req }) => req.user?.roles?.includes('admin') ? true : { owner: { equals: req.user?.id } }",
      create: "({ req }) => Boolean(req.user)",
    },
    fields: [
      { name: "title", type: "text", required: true },
      { name: "isCompany", type: "checkbox" },
      {
        name: "vatNumber",
        type: "text",
        safeAdminCondition: "(data) => Boolean(data?.isCompany)",
      },
      {
        name: "internalNotes",
        type: "textarea",
        safeAccess: {
          read: "({ req }) => Boolean(req.user?.roles?.includes('editor') || req.user?.roles?.includes('admin'))",
        },
      },
      {
        name: "code",
        type: "text",
        safeHooksBeforeChange: [
          "({ value }) => typeof value === 'string' ? value.trim().toUpperCase() : value",
        ],
      },
      {
        name: "parent",
        type: "relationship",
        relationTo: "tags",
        safeFilterOptions:
          "({ data }) => ({ name: { not_equals: data?.title } })",
      },
      {
        name: "address",
        type: "group",
        fields: [{ name: "city", type: "text" }],
      },
      { name: "city", type: "text", readValueFromField: "address.city" },
      {
        name: "owner",
        type: "relationship",
        relationTo: "users",
        safeHooksBeforeChange: [
          "({ req, operation, value }) => operation === 'create' ? req.user?.id : value",
        ],
      },
    ],
  },
  drafts: {
    versions: { drafts: true, maxPerDoc: 20 },
    custom: { publishByLanguage: true },
    accessByRoles: { readVersions: ["admin", "editor"] },
    safeAccess: {
      read: "({ req }) => req.user?.roles?.includes('editor') || req.user?.roles?.includes('admin') ? true : { _status: { equals: 'published' } }",
    },
    fields: [
      { name: "title", type: "text", required: true, localized: true },
      { name: "text", type: "richText", localized: true },
    ],
  },
  externalId: {
    admin: { useAsTitle: "erpCode" },
    custom: { externalIdField: "erpCode" },
    fields: [{ name: "erpCode", type: "text", required: true }],
  },
  documents: {
    upload: { mimeTypes: ["application/pdf"] },
    fields: [{ name: "title", type: "text" }],
  },
};

export const EXTENSION_SAMPLE = {
  extends: {
    collection: "tags",
    labels: { singular: "Topic", plural: "Topics" },
    admin: { hidden: "({ user }) => !user?.roles?.includes('admin')" },
    accessByRoles: { delete: ["admin"] },
    hiddenFields: ["description"],
    fields: [{ name: "color", type: "text" }],
  },
  fields: [],
};

export const CUSTOM_ENTITIES_HELP: HelpContent = {
  id: "custom-entities",
  intro:
    "A custom entity is a collection that you add to Mzinga without a release. Its definition is JSON: the fields, who may do what, and how it looks in the backoffice. It then works like every other collection, with a page in the backoffice, REST and GraphQL APIs, versions, events and the audit log. Only administrators can define custom entities.",
  related: ["roles", "access-rules", "permissions", "db-indexes"],
  parts: [
    {
      id: "steps",
      title: "Create one, step by step",
      points: [
        "Click **Create New** and enter a **name**. The **slug** is the name in the API, `/api/<slug>`. It is made from the name when you leave it empty. **Choose it well:** it can't be changed later without moving the documents.",
        "Choose a **kind**. It fills the editor with a template that you can change. Choosing another kind replaces what is in the editor.",
        "Change the **JSON definition**.",
        "**Publish** it. A draft is saved, but Mzinga doesn't apply it.",
        "**Reload the page:** the menu shows the new collection after a reload.",
      ],
    },
    {
      id: "restart",
      title: "When you need a restart",
      intro:
        "Most changes work within about a second, on every instance and without a restart. Some collections are set up only when Mzinga starts: a change to them waits for the next restart.",
      table: {
        head: ["What you do", "Restart?"],
        rows: [
          [
            "Create, change or delete an ordinary entity: fields, labels, access, versions, all of it",
            "**No**",
          ],
          ["Save a draft", "**No:** nothing is applied until you publish"],
          [
            "Change roles, access rules, event subscriptions or users",
            "**No**",
          ],
          [
            "Create, change or delete an entity with `auth` (its documents can log in)",
            "**Yes**",
          ],
          [
            "Create, change or delete an entity with `upload` (its documents are files)",
            "**Yes**",
          ],
          [
            "Create, change or delete an extension (`extends`), which changes an existing collection",
            "**Yes**",
          ],
          [
            "Change or delete an ordinary entity that one of these three points to with a relationship",
            "**Yes**, because it was set up together with them at the start",
          ],
          [
            "Add `auth` or `upload` to an ordinary entity",
            "**Yes.** Until then it runs in its previous version",
          ],
          [
            "Point from an ordinary entity to `users`, `media` or an entity with `upload`",
            "**No**, if that collection is already there",
          ],
          [
            "Anything, when the instance runs with `CUSTOM_ENTITIES_LIVE_REGISTRATION=false`",
            "**Yes**, always",
          ],
        ],
      },
      points: [
        "**Mzinga tells you.** The dashboard and the list of custom entities show the definitions that wait, with a **Restart now** button. Make all your changes first, then restart once.",
        "**A restart is never automatic.** The instances are replaced one at a time, so with two or more replicas nobody notices.",
        "**Without a restart button,** or when it says that the installation can't restart itself, ask the person who runs Mzinga to restart it.",
        "**Through the API,** each definition has `applyStatus` and `restartRequired`. Add `?restart=true` to the write, or call `POST /api/management/v1/instances/restart` once after all changes.",
      ],
    },
    {
      id: "status",
      title: "Is it applied?",
      intro: "`applyStatus` of a definition says where it stands:",
      table: {
        head: ["Status", "Meaning"],
        rows: [
          ["`applied`", "Every instance runs this version"],
          [
            "`pending`",
            "On its way: this takes a few seconds. If it stays, see **Problems** below",
          ],
          ["`pendingRestart`", "Waits for a restart"],
          ["`draft`", "Not published"],
          ["`unknown`", "No instance has reported yet"],
        ],
      },
    },
    {
      id: "structure",
      title: "What a definition looks like",
      intro:
        "A definition is one JSON object. JSON needs double quotes around names and texts, no comma after the last item, and has no comments. Only `fields` is required.",
      table: {
        head: ["Setting", "What it does"],
        rows: [
          ["`fields`", "The list of fields, in the order of the form"],
          [
            "`labels`",
            '`singular` and `plural`: the name in the menu. A text, or one for each language: `{ "en": "Product", "it": "Prodotto" }`',
          ],
          [
            "`admin.useAsTitle`",
            "The field shown as the title of a document. **Set it when no field is called `title`**, which is the default",
          ],
          ["`admin.group`", "The group in the menu"],
          ["`admin.defaultColumns`", "The columns of the list"],
          [
            "`admin.listSearchableFields`",
            "The fields in which the search box looks",
          ],
          ["`admin.description`", "A text above the list"],
          [
            "`admin.hidden`",
            "`true` hides the collection in the menu. This isn't protection: the API still answers",
          ],
          ["`accessByRoles`, `safeAccess`", "Who may do what, see **Access**"],
          [
            "`versions`",
            "History and drafts, see **Versions, drafts and languages**",
          ],
          [
            "`custom`",
            "Settings of Mzinga: `externalIdField`, `readModel` and `publishByLanguage`",
          ],
          [
            "`upload`, `auth`",
            "Documents that are files, or that can log in. They need a restart",
          ],
          [
            "`extends`",
            "Changes an existing collection instead of creating one. It needs a restart",
          ],
        ],
      },
      points: [
        "**Mzinga adds** `id`, `createdAt` and `updatedAt` to every document. Don't define them.",
        "**The slug** is the field above the editor, not a part of the JSON.",
        "**Other settings of a collection,** such as `hooks`, `endpoints`, `indexes`, `timestamps` or `defaultSort`, have no effect in a custom entity. A setting that doesn't exist at all is refused.",
      ],
      examples: [
        { title: "The smallest definition", code: DEFINITION_SAMPLES.smallest },
        { title: "A more complete one", code: DEFINITION_SAMPLES.products },
      ],
    },
    {
      id: "fields",
      title: "Settings of every field",
      table: {
        head: ["Setting", "What it does"],
        rows: [
          [
            "`name`",
            "The name in the database and the API: letters, digits and `_`, once in each level. Layout fields have none",
          ],
          ["`type`", "One of the types below"],
          [
            "`label`",
            "What the form shows, as a text or by language. Made from the name when it is missing",
          ],
          [
            "`required`",
            "`true`: a document can't be published without it. Drafts can",
          ],
          ["`localized`", "`true`: a value for each language"],
          ["`unique`", "`true`: no two documents have the same value"],
          ["`index`", "`true`: searches and sorting by this field are faster"],
          [
            "`defaultValue`",
            "The value of a new document. Not for relationships",
          ],
          ["`hidden`", "`true`: neither the form nor the API shows it"],
          ["`admin.description`", "A help text under the field"],
          [
            "`admin.position`",
            "`sidebar` puts the field on the right. Only for fields at the top level",
          ],
          ["`admin.width`", "For fields in a `row`, for example `50%`"],
          [
            "`admin.readOnly`",
            "`true`: the form shows it, but nobody can change it there. The API still can",
          ],
          [
            "`admin.hidden`",
            "`true`: the form doesn't show it. The API still returns it",
          ],
          [
            "`admin.placeholder`",
            "An example in the empty field, for texts and numbers",
          ],
          [
            "`admin.disableListColumn`, `admin.disableListFilter`",
            "`true`: not in the columns or the filters of the list",
          ],
        ],
      },
    },
    {
      id: "types",
      title: "Types of fields",
      table: {
        head: ["Type", "Holds", "Its own settings"],
        rows: FIELD_TYPES.map(([type, holds, settings]) => [
          `\`${type}\``,
          holds,
          settings,
        ]),
      },
      examples: FIELD_TYPES.map(([type, , , code]) => ({
        title: `\`${type}\``,
        code,
      })),
    },
    {
      id: "access",
      title: "Access",
      intro:
        "Say for each operation who may do it: `create`, `read`, `update`, `delete`, `readVersions` (see the history) and `unlock` (only with `auth`).",
      points: [
        '**`accessByRoles`** lists the roles, for example `"update": ["admin", "editor"]`. **Administrators aren\'t added by themselves:** write `admin` too. Every role must exist in Admin > Roles.',
        '**`safeAccess`** is a function in a text. It returns `true`, `false` or a query: then only the matching documents count. Use it for “their own records” or for visitors without an account: `"read": "() => true"` lets everybody read.',
        "**When both** set the same operation, `accessByRoles` wins.",
        "**What you don't set** is only for roles that can edit content, such as `admin` and `editor`. (An instance with `CUSTOM_ENTITIES_DEFAULT_ACCESS=open` still has the older rule.)",
        "**A field** can have its own `safeAccess` with `read`, `create` and `update`, but not `accessByRoles`.",
        "**Check the result** in Access control > Permissions.",
      ],
    },
    {
      id: "functions",
      title: "Functions in texts",
      intro:
        "JSON has no functions, so Mzinga takes them as text, written in JavaScript. They run on the server with full rights: write only what you understand. Use single quotes inside.",
      table: {
        head: ["Setting", "Where", "What the function gets and returns"],
        rows: [
          [
            "`safeAccess`",
            "Collection, field",
            "`{ req, id, data }`, with the caller in `req.user` (empty for a visitor). Returns `true`, `false` or, for a collection, a query",
          ],
          [
            "`safeAdminCondition`",
            "Field, tab",
            "`(data, siblingData, { user })`. Returns `true` when the form shows it. It hides, it doesn't protect",
          ],
          [
            "`safeFilterOptions`",
            "`relationship`, `upload`",
            "`{ data, siblingData, user, id, relationTo }`. Returns a query for the documents to choose from",
          ],
          [
            "`safeHooksBeforeChange`",
            "Field",
            "A **list** of functions that get `{ value, data, req, operation }` and return the value to save",
          ],
          [
            "`readValueFromField`",
            "Field",
            "Not a function: the path of another field, whose value is copied when the document is saved",
          ],
        ],
      },
      points: [
        "They work in fields inside groups, arrays, rows, collapsible sections and tabs, but **not inside `blocks`**.",
        "`admin.condition`, `validate` and `hooks` are the names in Mzinga's code. A definition with one of them can't be saved: use the names above.",
      ],
      examples: [{ title: "All of them", code: DEFINITION_SAMPLES.functions }],
    },
    {
      id: "versions",
      title: "Versions, drafts and languages",
      table: {
        head: ["Setting", "Effect"],
        rows: [
          [
            '`"versions": true`',
            "Every save keeps a version that can be restored",
          ],
          [
            '`"versions": { "drafts": true }`',
            "Drafts and publishing too. Documents get the field `_status`: `draft` or `published`",
          ],
          [
            '`"versions": { "drafts": { "autosave": true } }`',
            "Also saves the draft while you type",
          ],
          [
            '`"maxPerDoc": 20`',
            "Inside `versions`: how many versions of a document are kept",
          ],
          [
            '`"custom": { "publishByLanguage": true }`',
            "Each language is published on its own. Needs drafts and a field with `localized`",
          ],
        ],
      },
      points: [
        "**Drafts are not private by themselves.** Let `read` return `{ _status: { equals: 'published' } }` for everybody who shouldn't see them, as here.",
      ],
      examples: [
        {
          title: "Drafts that only editors see, with languages",
          code: DEFINITION_SAMPLES.drafts,
        },
      ],
    },
    {
      id: "relationships",
      title: "Relationships",
      points: [
        "**The other collection must exist first.** Create the supplier entity before the product that points to it. For two entities that point to each other, create one without the relationship, then the other, and add it at the end.",
        "**A definition can't be deleted** while another one points to it. Remove that relationship first.",
        "**The API** returns the related document inside the first one. `?depth=0` returns only its ID.",
      ],
    },
    {
      id: "external",
      title: "Data from other systems",
      points: [
        "`externalIdField` names the field with the ID of the other system: a `text`, `email` or `number` field at the top level, without `localized`. `POST /api/<slug>/upsert` and pipelines then change a record that is there and create one that isn't.",
        '`"readModel": true` next to it says that the collection is only a copy. It allows loads that send no events.',
      ],
      examples: [
        { title: "Records of an ERP", code: DEFINITION_SAMPLES.externalId },
      ],
    },
    {
      id: "uploads",
      title: "Files and logins",
      intro: "Both need a restart.",
      points: [
        "**`upload`:** each document is a file. `true`, or an object with `mimeTypes` (which files are accepted) and `imageSizes` (copies of a picture in other sizes).",
        "**`auth`:** each document is an account with email and password. Use it only for accounts that have nothing to do with the backoffice: its people are in Admin > Users, applications in Admin > API clients.",
      ],
      examples: [
        {
          title: "A collection of PDF files",
          code: DEFINITION_SAMPLES.documents,
        },
      ],
    },
    {
      id: "extension",
      title: "Extend an existing collection",
      intro:
        "The kind **Extension entity** adds to a collection that is already there, such as `stories` or `tags`. It needs a restart. Leave `fields` outside of `extends` empty.",
      table: {
        head: ["Setting in `extends`", "Effect"],
        rows: [
          ["`collection`", "The slug of the collection"],
          ["`fields`", "Fields to add, at the end of the form"],
          [
            "`hiddenFields`",
            "Names of fields to leave out, from the forms and from the answers of the API. The values stay in the database",
          ],
          [
            "`accessByRoles`, `access`",
            "Replaces the access of the operations that you name; the others stay. `access` takes functions in texts, like `safeAccess`",
          ],
          [
            "`labels`, `admin`",
            "New names and settings for the backoffice. `admin.hidden` can be `true` or a function in a text that gets `{ user }`",
          ],
        ],
      },
      examples: [
        {
          title: "Tags with a color, only for administrators",
          code: EXTENSION_SAMPLE,
        },
      ],
    },
    {
      id: "existing",
      title: "Change an entity that has documents",
      points: [
        "**Mzinga doesn't change the documents.** It changes only what it reads and writes from then on.",
        "**A field that you rename or remove** looks empty: the API no longer returns its values. They are still in the database under the old name, and show again when the field with that name is back.",
        "**A field that you remove** is gone from the form, but the API still returns its old values, to everybody who may read the document. If nobody should see them any more, empty them before you remove the field.",
        "**A field with another type** can make old documents hard to open or save. Better add a new field, copy the values, then remove the old one.",
        "**A new required field:** old documents stay as they are, but need a value at their next save.",
        '**`localized` on an existing field:** the old value counts for every language until the document is saved. Then it belongs only to the language in which it was saved. Don\'t turn `localized` off again: the values would then look like `{ "en": … }`.',
        "**`unique`** needs values that are different already. While there are duplicates, it has no effect, without a message: look for them first.",
        "**Without `unique` again,** the database still refuses duplicates, until somebody deletes the index of the field there.",
        "**A deleted entity** disappears from the API, but its documents stay in the database. **Deleted definitions** above the list brings it back, with its documents.",
        "**To see the effect first,** use the management API: `PUT /api/management/v1/entities/<slug>?dryRun=true` says what would change and how many documents it concerns. Without `dryRun`, it refuses to remove a field that has values, unless you add `allowDestructive=true`.",
      ],
    },
    {
      id: "problems",
      title: "Problems",
      table: {
        head: ["What you see", "Reason and remedy"],
        rows: [
          [
            "The definition can't be saved: a list of mistakes above the editor",
            "Each line names the field, for example `address.city`, and says what to do: a `type` that doesn't exist, a name used twice, options without a `value`, a collection that doesn't exist, a wrong setting. Correct them all, then save again",
          ],
          [
            "An older definition worked, and now it can't be saved",
            "It has a mistake that wasn't checked before Mzinga 2.7. It keeps working as it is until you save it: correct what the list says",
          ],
          [
            "“Unknown role(s) in accessByRoles”",
            "Create the role in Admin > Roles, or correct its name",
          ],
          [
            "“The slug … is already used”",
            "Another entity or a collection of Mzinga has it. Choose another one",
          ],
          [
            "It is saved, but the collection doesn't appear",
            "Is it published? Did you reload the page? Does it wait for a restart?",
          ],
          [
            "It is published and stays `pending`",
            "It was saved before Mzinga 2.7 with a mistake in a field, which was checked only when it was loaded. Open it and save it again: the list says what to correct. If it is right, the log of Mzinga has the reason after “isn't loaded”",
          ],
          [
            "A relationship is missing in the form",
            "The collection it points to doesn't exist, or its slug is wrong",
          ],
          [
            "Administrators get “not allowed”",
            "`accessByRoles` without `admin`",
          ],
          [
            "The list shows IDs instead of titles",
            "Set `admin.useAsTitle` to one of your fields",
          ],
        ],
      },
    },
    {
      id: "templates",
      title: "The kinds",
      intro: "“Staff” means the roles `admin` and `editor`.",
      table: {
        head: ["Kind", "What you get"],
        rows: CustomEntityTemplates.map(({ label, description }) => [
          label,
          description,
        ]),
      },
    },
  ],
};
