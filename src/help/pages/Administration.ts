import type { HelpContent } from "../HelpHtml";
import { FILTER_PARTS } from "./AccessRuleFilters";

/** Samples that the unit tests check against the real rules. */
export const ACCESS_RULE_SAMPLES = {
  deny: {
    description: "Editors don't delete stories",
    collectionSlug: "stories",
    operation: "delete",
    roles: ["editor"],
    effect: "deny",
    enabled: true,
  },
  filter: {
    description: "Public users see only released files",
    collectionSlug: "files",
    operation: "read",
    roles: ["public"],
    anonymous: true,
    effect: "filter",
    where: { isPrivate: { equals: false } },
    enabled: true,
  },
};
export const SCHEDULE_SAMPLES: [string, string][] = [
  ["*/5 * * * *", "Every five minutes"],
  ["0 * * * *", "Every hour, on the hour"],
  ["0 2 * * *", "Every day at 02:00"],
  ["30 8 * * 1-5", "Monday to Friday at 08:30"],
  ["0 6 1 * *", "On the first day of every month at 06:00"],
];

export const USERS_HELP: HelpContent = {
  id: "users",
  intro:
    "Users are people: those who work in the backoffice and those who log in to your sites and applications. What they may do comes from their roles. Applications don't get a user, but an API client.",
  related: ["roles", "api-clients", "permissions", "audit-log"],
  parts: [
    {
      id: "add",
      title: "Add a person",
      points: [
        "**With single sign-on,** there is nothing to do: the first login creates the user, with the role `public`, unless your login provider sends other roles. Then give them the roles they need here.",
        "**With a password:** click **Create New**, enter email, password and name, choose the roles and save. Turn on **Must change the password at the next login**: the password that you tell them then works for one login only, and you don't know the one they choose.",
        "**The backoffice opens only** for users with a role that has **Can open the backoffice**, such as `admin` or `editor`. With `public` alone, the login is refused.",
      ],
    },
    {
      id: "roles",
      title: "Roles of a user",
      points: [
        "A user can have several roles. Their rights add up.",
        "**Only administrators** can change roles. Everybody else can change their own name, photo and password, but not their roles.",
        "**A change works with the next request.** Nobody has to log in again.",
        "Give as few people as possible the role `admin`: it can do everything, and access rules don't limit it.",
      ],
    },
    {
      id: "passwords",
      title: "Passwords",
      intro:
        "For people who log in with a password of Mzinga. With an external provider, its rules count.",
      points: [
        "**What a password needs** is shown on the form of the user and where a new one is chosen. Without other settings: 12 characters, with an uppercase letter, a lowercase letter and a number. Whoever installed Mzinga can change it.",
        "**Passwords from before** go on working, also shorter ones. The rules count when somebody sets a new one.",
        "**Not one from before:** a new password can't be one of the last 12 of the account, also when an administrator sets it. Whoever installed Mzinga can choose another number. Mzinga remembers them from version 2.6 on, and never the passwords themselves.",
        "**Passwords don't expire,** unless whoever installed Mzinga set a number of days. After them, the login asks for a new password. Nobody is locked out.",
        "**Must change the password at the next login:** turn it on when you choose a password for somebody. After the login with it, the page asks for a new one, and then Mzinga clears the setting. A code of the second step is still needed.",
        "**A new password ends the open sessions.** The person logs in again everywhere, and connected AI assistants have to be connected again. Whoever changes their own password stays logged in in that browser.",
      ],
    },
    {
      id: "second-step",
      title: "A second step at login",
      intro:
        "With it, a password alone isn't enough: the person also enters a code from their phone or their mail. For people who log in with an external provider, set it up there.",
      points: [
        "**Turn it on for yourself:** open your account (top right), and in **Second step at login** click **Set it up**. The page shows every step.",
        "**The app is better than email.** Use Google Authenticator, Microsoft Authenticator or another one. Who can read your mail can also reset your password, so codes by email protect you less.",
        "**Keep the recovery codes** where you keep your passwords. Each one lets you in once, when the phone isn't there.",
        "**Make everybody use it:** in Admin > Roles, turn on **Needs a second step at login**. Who has none yet sets it up at the next login. Whoever is logged in stays logged in.",
        "**Somebody lost the phone and the codes?** An administrator opens the user and clicks **Turn off**. Check first that it is really that person who asks. After it, they set it up again.",
        "After five wrong codes, the account waits for a quarter of an hour.",
      ],
    },
    {
      id: "privileged",
      title: "Confirm each administration change",
      intro:
        "Only where **privileged identity management** is turned on for the installation. It protects Mzinga also when somebody else gets hold of the open login of an administrator.",
      points: [
        "**Administrators need a second step at login.** Who has none sets it up at the next login.",
        "**Saving a user, a role, an access rule or anything else of the administration asks for a code.** Type the one that your app shows now, or the one from your mail. Without it nothing is saved.",
        "**A code works once.** After a change, wait until the app shows the next one.",
        "**All administrators get an email** about each change: who made it, what changed and from where. If nobody knows about it, end the sessions of that person and set **Account expires**.",
        "**API keys and AI assistants can't change the administration** then. They still read, and work with content.",
      ],
    },
    {
      id: "sessions",
      title: "Where you are logged in",
      intro:
        "**Your account > Sessions** in the menu lists every browser and program that is logged in with your account, and how it got in.",
      points: [
        "**You don't know one of them?** Click **End this session**, then change your password.",
        "**You lost a device, or used a computer of somebody else?** End its session from here.",
        "**End all other sessions** leaves only the browser that you use now. Connected AI assistants lose their access, too.",
        "**Administrators** also see the sessions of everybody. For one person, open the user and click **Where this person is logged in**.",
        "**Ending a session doesn't lock anybody out:** the person can log in again. To prevent it, set **Account expires**.",
        "The name of the browser is what the program says of itself. API keys aren't in the list: they have no session.",
      ],
    },
    {
      id: "expiry",
      title: "An account that expires",
      intro:
        "For people who need Mzinga for a limited time, or to lock somebody without deleting anything.",
      points: [
        "Open the user in Admin > Users and set **Account expires**. From that moment they can't log in, and their API key, open sessions and connected assistants stop, too.",
        "**To lock somebody now,** choose the current time.",
        "**To let them in again,** choose a later date or clear it. Password, second step and API key are still the same.",
        "You can't change the date of your own account. Ask another administrator.",
      ],
    },
    {
      id: "leave",
      title: "When somebody leaves",
      points: [
        "**Block them at your login provider** if you use single sign-on. If you only delete the user here, their next login creates it again, with the role `public`.",
        "**You know the last day already?** Set **Account expires** on the user.",
        "**Remove their roles** or delete the user. Removing the roles keeps the name next to what they wrote.",
        "**API clients** that they created stay. Look in Admin > API clients for keys that they know, and generate new ones.",
      ],
    },
    {
      id: "login",
      title: "Login problems",
      table: {
        head: ["Problem", "What to do"],
        rows: [
          [
            "Too many wrong passwords",
            "The account is locked for ten minutes after five attempts. **Force Unlock** in the user opens it at once",
          ],
          [
            "Forgotten password",
            "**Forgot Password** on the login page sends an email, if Mzinga can send emails. Or an administrator sets a new one with **Change Password** and turns on **Must change the password at the next login**",
          ],
          [
            "Logged out after two hours",
            "That is how long a login lasts without activity",
          ],
          [
            "“Not allowed” after a login with single sign-on",
            "The user has no role that opens the backoffice",
          ],
        ],
      },
    },
    {
      id: "api",
      title: "Good to know",
      points: [
        "Without the role `admin`, a user sees only their own record.",
        "The audit log records new and deleted users, changes of roles, logins and failed logins.",
        "API keys of users are off by default. Use API clients.",
      ],
    },
  ],
};

export const ROLES_HELP: HelpContent = {
  id: "roles",
  intro:
    "A role is a name for a group of rights. You give roles to users and API clients. A role has general rights, its capabilities, and custom entities can name it in their access.",
  related: ["users", "access-rules", "permissions", "custom-entities"],
  parts: [
    {
      id: "built-in",
      title: "Roles that are always there",
      intro:
        "They can't be changed or deleted. Only **Needs a second step at login** can be turned on and off.",
      table: {
        head: ["Role", "Can do", "Opens the backoffice"],
        rows: [
          ["`admin`", "Everything", "Yes"],
          [
            "`editor`",
            "Create, change and delete content, alerts and forms. No administration",
            "Yes",
          ],
          [
            "`pipelines-admin`",
            "Work with all pipelines and their credentials",
            "Yes",
          ],
          [
            "`mzinga-owner`",
            "Manage its own organizations, projects and environments, where Mzinga has them",
            "Yes",
          ],
          [
            "`public`",
            "Read through the API what visitors without an account can't. The role of every new user",
            "No",
          ],
          [
            "`integration`",
            "Nothing by itself. For applications that load data: name it in the access of the collections they need",
            "No",
          ],
        ],
      },
    },
    {
      id: "own",
      title: "Your own roles",
      points: [
        "**The name** is what users, API clients and custom entities refer to: 2 to 50 lowercase letters, digits and dashes, starting with a letter. **It can't be changed later.** The **label** can.",
        "**No restart:** a new or changed role works at once. With several instances, the others follow within 30 seconds.",
        "**A role in use can't be deleted.** The message says where it is used: users, API clients, access rules or custom entities.",
      ],
    },
    {
      id: "capabilities",
      title: "Capabilities",
      table: {
        head: ["Capability", "What it allows"],
        rows: [
          [
            "Can open the backoffice",
            "Logging in here. What the person then sees depends on the other rights",
          ],
          [
            "Can create, edit and delete content",
            "Content, alerts and forms, with drafts and version history. Also custom entities **that don't say otherwise**",
          ],
          [
            "Can manage their own API key",
            "Only where API keys of users are turned on",
          ],
          ["Can read the audit log", "Reading it. Nobody can change it"],
          [
            "Can define pipelines",
            "Creating pipelines, and changing, running and deleting one's own. **Give it to people you trust:** a pipeline can read every content collection",
          ],
        ],
      },
    },
    {
      id: "example",
      title: "Example: a sales team",
      intro: "The team should work with contacts and nothing else:",
      points: [
        "Create the role `sales` with **Can open the backoffice** only.",
        'In the custom entity `contacts`, add it to the access: `"read": ["admin", "sales"]`, and the same for `create` and `update`.',
        "Give the role to the people in Admin > Users.",
        "Look at the column `sales` in Access control > Permissions.",
      ],
    },
    {
      id: "limits",
      title: "Good to know",
      points: [
        "**Rights add up.** A user with `public` and `sales` can do what either of them can. To take something away, use an access rule.",
        "**A role without capabilities** allows nothing until a custom entity names it.",
        "**Roles from single sign-on** that don't exist here are ignored. Create them with the same name first.",
      ],
    },
  ],
};

export const API_CLIENTS_HELP: HelpContent = {
  id: "api-clients",
  intro:
    "An API client is the account of an application: a site, an integration, a script. It has a name, roles and a key, but no password, and it can't open the backoffice. Give every application its own, so that you can see who did what and stop one without the others.",
  related: ["roles", "permissions", "audit-log", "users"],
  parts: [
    {
      id: "create",
      title: "Create a client and its key",
      points: [
        "Click **Create New**, enter a name that says what the application is, and choose the roles. `integration` is the default: it allows nothing until a collection names it.",
        "Save, then click **Generate new key**.",
        "**Copy the key now.** Mzinga shows it once and keeps only a fingerprint of it. A lost key can't be shown again: generate a new one.",
        "Store it where the application keeps its secrets, never in its code or in an email.",
      ],
      examples: [
        {
          title: "Use it",
          code: 'curl -H "Authorization: api-clients API-Key [API_KEY]" https://tenant.example.com/api/stories',
        },
        {
          title: "Check a key: the answer is the client itself",
          code: 'curl -H "Authorization: api-clients API-Key [API_KEY]" https://tenant.example.com/api/api-clients/me',
        },
      ],
    },
    {
      id: "manage",
      title: "Change, stop, renew",
      table: {
        head: ["You want to", "Do"],
        rows: [
          [
            "Renew the key without a break",
            "**Generate new key**, with the hours for which the old key keeps working (up to 168). Give the new one to the application in that time",
          ],
          [
            "Stop a key at once, for example because it leaked",
            "**Revoke key**",
          ],
          [
            "Pause the application",
            "Turn off **Enabled**. Turning it on again brings the same key back",
          ],
          ["End it on a certain day", "**Expires at**"],
        ],
      },
      points: [
        "**Key** in the sidebar shows how the current key begins, to recognise it.",
        "**Last used at** tells whether a client is still needed. It is at most a minute old.",
      ],
    },
    {
      id: "rights",
      title: "Which roles",
      points: [
        "**As few as possible.** A site that shows published content often needs no client at all.",
        "**`admin`** only for tools that manage Mzinga itself.",
        "**A client that writes** needs a role that the collection names for `create` and `update`. For content such as stories, a role with **Can create, edit and delete content**.",
      ],
    },
    {
      id: "oidc",
      title: "Without a key: a service account",
      intro:
        "An application that already has a service account at your login provider, such as Zitadel or Keycloak, can use its token instead of a key.",
      points: [
        "Open **OIDC service account** and enter the **Issuer** (`iss` in the token) and the **Subject** (`sub`).",
        "The application sends `Authorization: Bearer <access token>`. The roles of the client count, not those in the token.",
        "One service account belongs to one client only.",
      ],
    },
    {
      id: "problems",
      title: "Problems",
      table: {
        head: ["What you see", "Reason"],
        rows: [
          [
            "The application gets only public data, or `403`",
            "The key is wrong, disabled, expired or revoked: Mzinga then treats the caller as a visitor, without an error. Check it with `/api/api-clients/me`",
          ],
          [
            "The key is right, but writing is refused",
            "No role of the client may do it. Look in Access control > Permissions",
          ],
          [
            "The header is ignored",
            "It must begin with `api-clients API-Key`, with a space before the key",
          ],
        ],
      },
    },
  ],
};

export const ACCESS_RULES_HELP: HelpContent = {
  id: "access-rules",
  intro:
    "An access rule takes a right away: it forbids an operation, hides a field, or limits people to some of the documents. It never gives a right. Use it when a role may do too much in one collection.",
  related: ["permissions", "roles", "custom-entities"],
  parts: [
    {
      id: "create",
      title: "Create a rule",
      table: {
        head: ["Field", "Meaning"],
        rows: [
          [
            "Description",
            "What the rule is for. The permissions page shows it",
          ],
          [
            "Collection, operation",
            "What it is about: `create`, `read`, `update`, `delete`, `read versions` or `unlock`",
          ],
          [
            "Field",
            "Empty: the whole document. Otherwise a path such as `price`, `meta.note` or `items.sku`: the rule is about this field only, for create, read or update",
          ],
          [
            "Roles",
            "**Empty means everybody except administrators, visitors without an account too.** Otherwise whoever has one of the roles",
          ],
          [
            "Also applies to anonymous requests",
            "Adds visitors without an account to the roles you chose",
          ],
          ["Effect", "**Deny**, or **Filter**: only the documents that match"],
          ["Filter", "Which documents stay, as JSON. See **Filters** below"],
          ["Enabled", "Turn a rule off without losing it"],
        ],
      },
      points: [
        "**Preview the effect** shows what the rule changes, before you save it.",
        "**No restart:** a rule works at once. With several instances, the others follow within 30 seconds.",
      ],
      examples: [
        {
          title: "Editors don't delete stories",
          code: ACCESS_RULE_SAMPLES.deny,
        },
        {
          title: "Visitors and public users see only files that aren't private",
          code: ACCESS_RULE_SAMPLES.filter,
        },
      ],
    },
    ...FILTER_PARTS,
    {
      id: "together",
      title: "Several rules",
      points: [
        "Every rule that matches counts, on top of the access of the collection. Their order doesn't matter.",
        "One **Deny** is enough to forbid something.",
        '**Several filters must all match.** A rule for Italy and one for Switzerland leave nothing: write one rule with `{ "country": { "in": ["it", "ch"] } }`.',
        "**Somebody with two roles** gets the rules of both.",
      ],
    },
    {
      id: "limits",
      title: "What rules can't do",
      points: [
        "**They never apply to administrators,** so nobody can lock them out.",
        "**They can't be about** users, roles, API clients or access rules.",
        "**A required field without languages** can't be hidden from reading, because the GraphQL API promises that it is there. This is possible where GraphQL is turned off, or when the field has a read rule of its own.",
        "**Events** aren't limited: Mzinga sends the whole document. A pipeline writes as the API client **Kestra pipelines**: rules count for it, unless it has the role `admin`.",
      ],
    },
    {
      id: "export",
      title: "Export and import",
      intro:
        "To copy rules to another instance or keep them in Git. The **key** of a rule connects both sides.",
      points: [
        "`GET /api/access-rules/export` returns all rules, `POST /api/access-rules/import` creates and changes them.",
        'With `"dryRun": true`, the import only says what it would do. With `"mode": "replace"`, it also deletes rules that aren\'t in the file.',
      ],
    },
  ],
};

export const PERMISSIONS_HELP: HelpContent = {
  id: "permissions",
  intro:
    "This page shows what each role can really do, in every collection and field. Nothing can be changed here. Mzinga asks its own access functions, so the page is always right, with custom entities and access rules.",
  related: ["roles", "access-rules", "custom-entities"],
  parts: [
    {
      id: "read",
      title: "Read the table",
      table: {
        head: ["Result", "Meaning"],
        rows: [
          ["✓ allowed", "The role can do it with every document"],
          ["✗ denied", "The role can't do it"],
          [
            "◐ filtered",
            "Only with some documents, for example published ones or their own",
          ],
          [
            "↑ inherits",
            "A field without a rule of its own: as its collection says",
          ],
          [
            "! error",
            "The access function failed. In a custom entity, look at its `safeAccess`",
          ],
        ],
      },
      points: [
        "**Each column is one role alone.** Somebody with two roles can do what either of them can.",
        "**Anonymous** are visitors without an account.",
        "**A cell marked “rule”** is limited by an access rule. Hold the mouse over it to see which one.",
        "**A role marked as missing** is named in a custom entity, but doesn't exist in Admin > Roles.",
      ],
    },
    {
      id: "where",
      title: "Where to change something",
      table: {
        head: ["You want to", "Go to"],
        rows: [
          [
            "Give a role a right in a custom entity",
            "The definition: `accessByRoles`",
          ],
          [
            "Give a role the right to edit content",
            "Admin > Roles: **Can create, edit and delete content**",
          ],
          ["Take a right away", "Admin > Access rules"],
          ["Give a person a role", "Admin > Users"],
        ],
      },
    },
  ],
};

export const AUDIT_LOG_HELP: HelpContent = {
  id: "audit-log",
  intro:
    "The audit log says who changed what and when. Mzinga writes it by itself, and nobody can change or delete an entry, administrators included.",
  related: ["users", "api-clients", "roles", "event-subscriptions"],
  parts: [
    {
      id: "what",
      title: "What it records",
      table: {
        head: ["Kind", "Examples"],
        rows: [
          [
            "Changes",
            "`create`, `update` and `delete` in every collection, custom entities included",
          ],
          [
            "Accounts",
            "`login`, `login-failed`, `logout`, `password-changed`, `password-reset`, `account-unlocked`",
          ],
          [
            "Operations",
            "Restarts, new signing secrets, repeated deliveries, runs of pipelines started by hand",
          ],
          [
            "Reads",
            "`read`, only if the instance runs with `AUDIT_LOG_READS=true`",
          ],
        ],
      },
      points: [
        "**For content,** an entry has the names of the changed fields, not their values, because content can hold personal data.",
        "**For administration,** such as roles, access rules and definitions of custom entities, it has the old and the new values.",
        "**Passwords, keys and secrets** are always `[redacted]`.",
        "**A save without a change** isn't recorded.",
      ],
    },
    {
      id: "find",
      title: "Find something",
      points: [
        "Choose **collections**, **types of operation** or **Administration only** above the list. For more, such as a day or a document, use **Filters**.",
        "**What happened to a document:** filter by Document Id with its ID, which is at the end of its address in the backoffice.",
        "**What somebody did:** filter by the ID of the actor.",
        "**What belongs together:** entries of the same request have the same **correlation ID**, also when an application or a pipeline made several changes.",
      ],
    },
    {
      id: "entry",
      title: "Read an entry",
      table: {
        head: ["Field", "Meaning"],
        rows: [
          [
            "Actor",
            "Who: a user, an API client, `system` (Mzinga itself) or `anonymous`",
          ],
          ["Origin", "Where it came from, for example an integration"],
          ["Outcome", "`success` or `failure`"],
          ["Changes", "What changed"],
          [
            "Details",
            "More, depending on the action. The entry of a deleted custom entity has its whole definition",
          ],
          ["Expires at", "When the entry is deleted"],
        ],
      },
    },
    {
      id: "access",
      title: "Who can read it, and how long",
      points: [
        "Administrators, and roles with **Can read the audit log**.",
        "Entries are kept for 365 days, unless `AUDIT_LOG_RETENTION_DAYS` says otherwise. A new value counts for new entries.",
      ],
    },
    {
      id: "out",
      title: "Use it elsewhere",
      points: [
        "**API:** `GET /api/management/v1/audit-log`, with filters such as `collection`, `action`, `actor`, `since` and `until`.",
        '**A SIEM:** with `AUDIT_LOG_STDOUT=true`, Mzinga also writes each entry to its log, as one line of JSON with `"type": "mzinga.audit"`.',
      ],
    },
  ],
};

export const EVENT_SUBSCRIPTIONS_HELP: HelpContent = {
  id: "event-subscriptions",
  intro:
    "An event subscription tells another system when something changes in Mzinga: it sends a message to a web address or to RabbitMQ. Pipelines with an event trigger don't need one.",
  related: ["scheduled-tasks", "audit-log", "custom-entities"],
  parts: [
    {
      id: "create",
      title: "Create a subscription",
      table: {
        head: ["Field", "Meaning"],
        rows: [
          [
            "Key",
            "A stable name, for tools that manage subscriptions. Made for you when it is empty",
          ],
          ["Collection", "Any collection, custom entities included"],
          [
            "Field",
            "Usually empty. With the name of a field at the top level, the event is about this field",
          ],
          ["Events", "When to send, see below"],
          ["Target", "**HTTP** with an address, or **RabbitMQ**"],
          [
            "Envelope version",
            "`v2` for everything new. `v1` is the message of Mzinga 0.x",
          ],
          [
            "Sign deliveries",
            "Adds a signature, so that the receiver can check that the message is from Mzinga. HTTP with v2 only",
          ],
        ],
      },
      points: [
        "**No restart:** a subscription works within about a second.",
        "**Send a test** through the API: `POST /api/management/v1/event-subscriptions/<id>/test`.",
      ],
    },
    {
      id: "events",
      title: "Which event",
      table: {
        head: ["Event", "When"],
        rows: [
          [
            "`afterChange`",
            "A document was created or changed. **This is the one you want in most cases**",
          ],
          ["`afterDelete`", "A document was deleted"],
          [
            "`afterLogin`, `afterLogout`, `afterForgotPassword`",
            "Only for collections with logins, such as users",
          ],
          [
            "`beforeChange`, `beforeValidate`, `beforeDelete`",
            "Before it happens. The message can't stop or change it",
          ],
          [
            "`beforeRead`, `afterRead`",
            "With every read: many messages. Avoid them",
          ],
          ["`afterError`", "The REST API answered with an error"],
        ],
      },
      points: [
        "`data.operation` in the message says whether a document is new (`create`) or changed (`update`).",
        "Drafts send events too. `data.doc._status` tells them apart.",
      ],
    },
    {
      id: "message",
      title: "What the receiver gets",
      examples: [
        {
          title: "A v2 message (shortened)",
          code: {
            specversion: "1.0",
            id: "01JF3Q8M2X7Y5K9T4R6W0ZB1CD",
            type: "HOOKSURL_STORIES_AFTERCHANGE",
            subject: "stories/65a0",
            time: "2027-01-15T10:00:00.000Z",
            locale: "en",
            data: {
              operation: "update",
              doc: { id: "65a0", title: "New title" },
              previousDoc: { id: "65a0", title: "Old title" },
            },
          },
        },
      ],
      points: [
        "**Answer quickly** with a status from 200 to 299, within ten seconds, and do the work afterwards.",
        "**The same message can come twice.** Remember its `id` and ignore a second one.",
        "**A receiver that writes back to Mzinga** sends the header `X-Mzinga-Hops` with the `hops` of the message plus one, so that loops stop.",
        "**RabbitMQ:** v2 messages go to the exchange `mzinga_events_v2`.",
      ],
    },
    {
      id: "deliveries",
      title: "Deliveries",
      intro:
        "The form of a subscription lists what was sent. A message is stored together with the change, so none gets lost when the receiver is down.",
      table: {
        head: ["Status", "Meaning"],
        rows: [
          ["`pending`", "Waits, or is tried again"],
          ["`delivered`", "The receiver accepted it"],
          [
            "`dead`",
            "Mzinga gave up, after 12 attempts in about 25 minutes. Correct the reason, then send it again with **Replay dead deliveries**",
          ],
          [
            "`cancelled`",
            "The subscription was turned off or deleted before the delivery",
          ],
        ],
      },
      points: [
        "**Turning a subscription off** cancels what still waits. It isn't a pause.",
      ],
    },
    {
      id: "signing",
      title: "Signatures",
      points: [
        "**The secret is shown once,** when it is made. Give it to the receiver, which checks the headers `webhook-id`, `webhook-timestamp` and `webhook-signature`. There are ready libraries for this, called Standard Webhooks.",
        "**Generate new secret** renews it. The old one keeps working for a day, so that nothing breaks.",
      ],
    },
  ],
};

export const DB_INDEXES_HELP: HelpContent = {
  id: "db-indexes",
  intro:
    "An index makes the database find documents faster, like the index of a book. Create one when a collection has many documents and a list or an API call that filters or sorts is slow.",
  related: ["custom-entities", "event-subscriptions"],
  parts: [
    {
      id: "which",
      title: "Do you need this page?",
      points: [
        '**For a custom entity: no.** Write `"index": true` in the field of its definition. This page is for the collections of Mzinga.',
        "**For the ID and the dates of creation and change:** they are fast already.",
        "**Every index costs** a little time with each save, and memory. Create only what you need.",
      ],
    },
    {
      id: "create",
      title: "Create an index",
      table: {
        head: ["Field", "Meaning"],
        rows: [
          ["Name", "The name in the database, once in each collection"],
          ["Collection Reference", "The collection"],
          [
            "Definition",
            "The fields, in order: `1` ascending, `-1` descending",
          ],
          ["Options", "Settings of MongoDB, usually empty"],
        ],
      },
      examples: [
        { title: "Definition: one field", code: { title: 1 } },
        {
          title:
            "Definition: filter by status and sort by date, the newest first",
          code: { _status: 1, updatedAt: -1 },
        },
        { title: "Options: every value only once", code: { unique: true } },
      ],
      points: [
        "**The order counts:** first the fields that you filter by, then the one you sort by.",
        "**A field with languages** has one value for each: write `title.en`.",
        "**With `unique`,** remove duplicates first. The index can't be made while there are any.",
        "**No restart:** the index is made when you save. With many documents, this takes a while.",
      ],
    },
    {
      id: "change",
      title: "Change or delete one",
      points: [
        "An index can't be changed: delete it and create a new one.",
        "Deleting it here removes it from the database too. No document is lost.",
      ],
    },
  ],
};

export const SCHEDULED_TASKS_HELP: HelpContent = {
  id: "scheduled-tasks",
  intro:
    "A scheduled task gives a signal at certain times. It does no work itself: something else listens to it, such as an event subscription. To run steps on a schedule, a pipeline with a schedule trigger is simpler.",
  related: ["event-subscriptions", "audit-log"],
  parts: [
    {
      id: "create",
      title: "Create a task",
      table: {
        head: ["Field", "Meaning"],
        rows: [
          ["Name", "The receiver reads it to know what to do"],
          ["Schedule (cron)", "When, see below"],
          [
            "Time zone",
            "For example `Europe/Rome`. The default is `UTC`. Summer time is taken into account",
          ],
          ["Enabled", "Turn it off to pause it"],
          ["Next Run, Last Execution Time", "Filled in by Mzinga"],
        ],
      },
      points: ["**No restart:** a new or changed task counts at once."],
    },
    {
      id: "cron",
      title: "Write a schedule",
      intro:
        "Five fields with a space between them: minute (0 to 59), hour (0 to 23), day of the month (1 to 31), month (1 to 12), day of the week (0 to 6, 0 is Sunday). `*` means every, `*/5` every fifth, `1-5` from one to five, `1,15` one and fifteen.",
      table: {
        head: ["Schedule", "When"],
        rows: SCHEDULE_SAMPLES.map(([cron, when]) => [`\`${cron}\``, when]),
      },
    },
    {
      id: "react",
      title: "Do something at that time",
      points: [
        "Create an event subscription for the collection `scheduled-tasks`, with the field `lastExecution` and the event `afterChange`.",
        "The message has the task in `data.doc`: look at its `name`.",
      ],
    },
    {
      id: "limits",
      title: "Good to know",
      points: [
        "**Each time once,** also with several instances.",
        "**When Mzinga was not running,** a missed time is made up for once, and then the task goes on with the next one.",
        "**Last Execution Time** is the planned time, not the moment of the signal.",
        "**At most once a minute.** Mzinga looks every minute for tasks that are due.",
      ],
    },
  ],
};
