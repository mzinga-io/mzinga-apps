![Node.js](https://img.shields.io/badge/Node.js-22.12+-brightgreen?logo=node.js)
![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)
![Dockerized](https://img.shields.io/badge/Docker-Supported-blue?logo=docker)
![MongoDB](https://img.shields.io/badge/Database-MongoDB-green?logo=mongodb)
![Redis](https://img.shields.io/badge/Cache-Redis-red?logo=redis)
![RabbitMQ](https://img.shields.io/badge/Messaging-RabbitMQ-orange?logo=rabbitmq)
![Mzinga core](https://img.shields.io/badge/core-Mzinga-000000)
![CI/CD](https://img.shields.io/badge/CI/CD-Ready-blueviolet?logo=githubactions)
![Status](https://img.shields.io/badge/Status-Active-brightgreen)

**Mzinga** is an open source **Data API platform**: a backend that turns the collections and fields you define into REST and GraphQL APIs, with authentication, access control, an admin panel and **event-driven integration** through RabbitMQ and HTTP webhooks. It serves websites (as a headless CMS), mobile apps, internal tools and integrations from the same API. Mzinga runs on **MongoDB**, with optional **Redis** caching and **RabbitMQ** messaging, and is built for SaaS and enterprise environments.

Mzinga is built on [Mzinga Core](https://github.com/mzinga-io/mzinga-core), the fork of [Payload CMS](https://payloadcms.com/) version 2 created and maintained by Newesis srl. Documentation: [docs.mzinga.io](https://docs.mzinga.io).

**Documentation:** [docs.mzinga.io](https://docs.mzinga.io), with the [operator upgrade guide](https://docs.mzinga.io/upgrading/upgrading-mzinga-apps-2.0) and [versions and support](https://docs.mzinga.io/upgrading/versions-and-support). This README is the reference for the application's configuration.

## 🚀 Key Features

- **APIs from your data model:** collections and custom entities become REST and GraphQL APIs, with an admin panel to manage content.
- **Custom entities without a release:** define collections in the admin panel or through the management API; plain collections are registered live, on every instance, without a restart.
- **Access control:** roles and capabilities stored in the database, per-entity access settings (closed by default), access rules that restrict access without a release, and a permissions matrix.
- **Single sign-on:** OIDC login (Zitadel, Keycloak or another provider) for the admin panel, plus bearer tokens and service accounts for applications.
- **API clients:** application credentials with their own roles, separate from user accounts.
- **Event-driven integration:** event subscriptions (no restart) to RabbitMQ and HTTP webhooks, CloudEvents envelope v2, guaranteed delivery through a transactional outbox.
- **Pipelines:** move and transform data between Mzinga and other systems without code, with [Kestra](https://kestra.io): events, schedules, RabbitMQ or Kafka start a run; steps transform data and files, call APIs, loop over lists, translate documents, ask AI models, and work with other systems: [work tools](#work-tools) such as Jira and GitHub, CRM and service desks such as Salesforce and ServiceNow, [cloud storage](#cloud-storage) and [data lakes](#data-lakes). Off by default. See [Pipelines](#pipelines).
- **Languages:** contents in several languages, [each published on its own](#publishing-each-language-on-its-own), with optional [automatic translation](#translations).
- **API description and SDK:** every instance describes its API in [OpenAPI](#api-description-openapi), custom entities included; a typed [TypeScript SDK](#typescript-sdk).
- **Help pages:** the admin panel [explains](#help-pages) custom entities, access rules, pipelines and the rest of the administration, with samples.
- **Real-time updates:** `MZINGA_MODE=realtime` pushes changes to Socket.IO clients, filtered by each client's own access.
- **Scheduled tasks:** cron-style tasks fired by Mzinga itself.
- **Audit log:** every change and administrative action, with its details.
- **File storage:** local volume or cloud storage (Amazon S3 or S3-compatible, Azure Blob Storage, Google Cloud Storage), with signed URLs.
- **Operations:** health probes, structured logs, OpenTelemetry tracing, rolling restarts, and the [Helm chart](https://github.com/mzinga-io/helm-charts) for Kubernetes.

## 🧩 Ideal Use Cases

- Headless CMS for websites and mobile apps
- SaaS platforms with customizable data models and automation workflows
- Integration hubs that react to changes through RabbitMQ, webhooks and pipelines
- Internal tools and back offices with fine-grained access control

## 📋 System Overview

| Feature           | Description                                                                                                       |
| ----------------- | ----------------------------------------------------------------------------------------------------------------- |
| **Base Platform** | Mzinga Core 2.x (hard fork of Payload CMS 2)                                                                      |
| **Runtime**       | Node.js 22.12 or later                                                                                            |
| **Data**          | MongoDB (replica set); Redis (optional cache); RabbitMQ (messaging); Kestra with PostgreSQL (optional, pipelines) |
| **Processes**     | One image per role: API, backoffice, real-time (`MZINGA_MODE`)                                                    |
| **Security**      | Roles and capabilities, access rules, OIDC SSO, API clients, audit log                                            |
| **Deployment**    | Container images on `ghcr.io/mzinga-io`, Helm chart `mzinga`                                                      |

# SETUP

## Prerequisites

Before you begin, ensure you have the following tools installed on your system:

1. **Node.js:** Version 22.12 or later. [Download Node.js.](https://nodejs.org)
2. **npm:** Node.js package manager. Comes bundled with Node.js.
3. **Docker:** Required for containerizing the application. [Download Docker.](https://docs.docker.com/desktop/install/)
4. **Git:** Version control system. [Download Git.](https://git-scm.com/downloads)

## Basic Configuration

To run Mzinga locally, you need to configure several environment variables. These can be set in a `.env` file at the project root.

### Required Configuration Keys

| Key                                 | Description                                                                                                                                                                  | Example Value                                                                    | Required |
| ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- | -------- |
| `MONGODB_URI`                       | MongoDB connection string.                                                                                                                                                   | mongodb://admin:admin@localhost:27017/app?authSource=admin&directConnection=true | Yes      |
| `MZINGA_SECRET`                     | Secret key for session and JWT signing. Use a long random value.                                                                                                             | [RANDOM_SECRET]                                                                  | Yes      |
| `PORT`                              | Port on which the Mzinga app will run.                                                                                                                                       | 3031                                                                             | No       |
| `MZINGA_PUBLIC_SERVER_URL`          | Public URL of the Mzinga server (used for links, etc.).                                                                                                                      | [http://localhost:3031](http://localhost:3031)                                   | No       |
| `TENANT`                            | Tenant identifier (used for multi-tenancy or data separation).                                                                                                               | local-tenant                                                                     | Yes      |
| `ENV`                               | Environment (e.g., `prod`, `dev`).                                                                                                                                           | prod                                                                             | Yes      |
| `MZINGA_TRUST_PROXY`                | Number of reverse proxies in front of Mzinga (see [Behind a proxy](#behind-a-proxy)). `0` when clients connect directly.                                                     | 1                                                                                | No       |
| `DISABLE_TRACING`                   | Set to `1` to disable OpenTelemetry tracing (recommended for local dev).                                                                                                     | 1                                                                                | No       |
| `REDIS_URI`                         | Redis connection string (required if using Redis cache plugin).                                                                                                              | redis://localhost:6379                                                           | No\*     |
| `MZINGA_PUBLIC_ENABLE_CACHE_PLUGIN` | Enable Redis cache plugin (`true` or `false`).                                                                                                                               | true                                                                             | No\*     |
| `DRIVER_OPTS_DEVICE`                | Path for Docker volume data. **Warning:** Defaults to `/tmp` for temporary development. Change to a persistent path (e.g., `~/mzinga-data`) to prevent data loss on restart. | /tmp                                                                             | Yes      |
| `DRIVER_OPTS_TYPE`                  | Docker volume driver type.                                                                                                                                                   | none                                                                             | Yes      |
| `DRIVER_OPTS_OPTIONS`               | Docker volume driver options.                                                                                                                                                | bind                                                                             | Yes      |
| `MZINGA_DOCKER_COMPOSE_REPLICAS`    | Number of replicas for Docker Compose services.                                                                                                                              | 0                                                                                | No       |
| `MONGO_HOST`\*\*                    | Hostname or IP for MongoDB (used in some healthchecks).                                                                                                                      | 192.168.1.233                                                                    | Yes      |

\*`REDIS_URI` and `MZINGA_PUBLIC_ENABLE_CACHE_PLUGIN` are only required if you want to enable Redis caching.

The 0.x names (`PAYLOAD_SECRET`, `PAYLOAD_PUBLIC_*` and the other `PAYLOAD_*` variables) are still read until Mzinga 3.0: every `MZINGA_*` variable is also accepted under its `PAYLOAD_*` name, and when both are set with different values the `MZINGA_*` one wins (with a warning).
\*\*`MONGO_HOST`'s value changes everytime you connect to a new network. This is the IP address of your machine on the local network. To get its value, open a terminal and run `ifconfig | grep 192`, the IP after inet is your machine's IP.

> **Note:** If you use Docker Compose, these variables are automatically picked up from `.env`.

---

## Versions and support

| Line              | Status                            | Updates                                              |
| ----------------- | --------------------------------- | ---------------------------------------------------- |
| **2.x** (current) | Supported                         | New features, bug fixes and security fixes.          |
| **1.x**           | End of support (22 December 2026) | No updates, security fixes included. Upgrade to 2.x. |
| **0.x**           | End of life                       | No updates. Upgrade to 2.x.                          |

**0.x to 1.0.0 is a transparent upgrade.** Apps 1.0.0 is apps **0.31.1**, the last 0.x release, promoted to 1.0.0 without code changes (only the version number differs), so that core, apps and the Helm chart share the major version. Likewise, the `mzinga` chart 1.0.0 is chart **0.13.6** (application version 0.31.1) renumbered. From any 0.x release, upgrading to 1.0.0 is the same as upgrading to 0.31.1: no configuration or data changes.

**1.x (or 0.x) to 2.x** is a major upgrade: read [Upgrading from 0.x](#upgrading-from-0x) below (it covers 1.x too, since 1.0.0 is 0.31.1) and the [migration guide on docs.mzinga.io](https://docs.mzinga.io).

---

## Container images

Every release is published as two public images, free to pull without credentials:

| Image                                 | Contents                                                |
| ------------------------------------- | ------------------------------------------------------- |
| `ghcr.io/mzinga-io/mzinga-api`        | The API (REST, GraphQL, management API, event delivery) |
| `ghcr.io/mzinga-io/mzinga-backoffice` | The admin panel                                         |

Tags are the release versions (for example `2.0.0`); `latest` points to the newest stable release. Pre-releases (`-alpha.N`, `-beta.N`, `-rc.N`) are never tagged `latest`. Mzinga 2.0 ships core, apps and the Helm chart together as 2.0.0. The `1.0.0-alpha.N` and `1.0.0-beta.N` images were early 2.0 prereleases: use `2.0.0` instead.

These are the official images from Mzinga 2.0 (apps 2.0) onward. Earlier versions (0.x and 1.0.0) were published only to `newesissrl.azurecr.io/mzinga/payload/gh/api` and `newesissrl.azurecr.io/mzinga/payload/gh/backoffice`. Every build is still pushed there too, for compatibility, until that registry is retired. To run Mzinga on Kubernetes, use the Helm chart in [mzinga-io/helm-charts](https://github.com/mzinga-io/helm-charts).

## Running with Docker Compose

You can run the stack using Docker Compose in two modes.

### For a Persistent Environment (Recommended)

Use this method to ensure your data (database, uploads, etc.) is saved permanently and survives Docker restarts.

1.  **Create a persistent directory on your machine:**
    Choose a permanent location to store your data, for example, in your home directory.

    ```sh
    mkdir -p ~/mzinga-data
    ```

2.  **Configure your `.env` file:**
    Set `DRIVER_OPTS_DEVICE` to the **absolute path** of the directory you just created.

    ```sh
    # Example for macOS:
    # DRIVER_OPTS_DEVICE=/Users/your-user/mzinga-data
    #
    # Example for Linux:
    # DRIVER_OPTS_DEVICE=/home/your-user/mzinga-data

    DRIVER_OPTS_DEVICE= # <-- SET YOUR ABSOLUTE PATH HERE
    ```

    Also ensure the other required variables are set:

    ```sh
    MONGO_HOST=[your_192_ip_address]
    DRIVER_OPTS_TYPE="none"
    DRIVER_OPTS_OPTIONS="bind"
    ```

3.  **Start all services:**
    ```sh
    docker compose up
    ```

### For a Temporary, Disposable Environment

Use this method for quick tests where you do not need to keep your data.

> **Warning:** Using `/tmp` means all your data will be deleted when you shut down or restart Docker.

1.  **Ensure your `.env` file is configured as follows:**

    ```sh
    MONGO_HOST=[your_192_ip_address]
    DRIVER_OPTS_TYPE="none"
    DRIVER_OPTS_OPTIONS="bind"
    DRIVER_OPTS_DEVICE=/tmp
    ```

2.  **Create needed volume folders (and/or clean them up if needed):**
    This command is useful to ensure you start with a clean slate.

    ```sh
    echo "Cleanup"
    rm -rf /tmp/database /tmp/mzinga /tmp/messagebus

    echo "Create"
    mkdir -p /tmp/database /tmp/mzinga /tmp/messagebus
    ```

3.  **Start all services:**

    ```sh
    docker compose up
    ```

4.  **Access the app:**
    Open [http://localhost:3000](http://localhost:3000) (or the port you set in `PORT`).

---

## Running Locally with npm

1. **Install dependencies:**

   ```sh
   npm install
   ```

2. **Start the application:**

   ```sh
   npm run dev
   ```

3. **Access the app:**
   Open [http://localhost:3000](http://localhost:3000) (or the port you set in `PORT`).

4. **Required services:**
   - **MongoDB:** a replica set is recommended (event delivery uses transactions and change streams; on a standalone server Mzinga starts with a warning and loses those guarantees). `docker compose up` starts one. A standalone instance for quick tests:

     ```sh
     docker run --rm -it -d -p 27017:27017 -e MONGO_INITDB_ROOT_USERNAME=admin -e MONGO_INITDB_ROOT_PASSWORD=admin mongo:latest
     ```

   - **Redis (optional, for cache):**

     ```sh
     docker run -d --name redis-stack-server -p 6379:6379 redis/redis-stack-server:latest
     ```

---

## Additional Notes

- For development, you can use the default values provided in the `.env` example. You can use the `.env.template` file as a starting point and edit it accordingly.
- If you change ports or credentials, update your `.env` and `docker-compose.yml` accordingly.
- For advanced configuration, see the comments in `docker-compose.yml` and `src/mzinga.config.ts`.

### Backoffice look

The backoffice uses the Mzinga palette, in [`src/admin/theme.scss`](src/admin/theme.scss): steel greys and black for text and surfaces, blue for primary actions and keyboard focus, a red bar across the top and red for the current page and errors, yellow for warnings and for keyboard focus in the dark theme. Success messages stay green. The colours keep text at a contrast of at least 4.5:1 in the light and dark themes. The login pages show the Mzinga logo and the breadcrumbs start with the Mzinga mark (its two arcs around `</>`), both drawn in the theme's colours; the favicon is the same mark. To use your own images, set `MZINGA_PUBLIC_CUSTOM_LOGO_SRC` and `MZINGA_PUBLIC_CUSTOM_ICON_SRC` to their URLs (shown at 180 and 32 pixels wide).

### Internal endpoints

| Key                   | Default | Effect                                                                                                                                |
| --------------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `DEBUG_HOOKS_ENABLED` | `false` | `true` enables `/debug/hooks/<collection>/[<field>/]<hook>`, which logs posted bodies at debug level, for trying out webhook targets. |

**Custom entity definitions:** each instance reads them from the database when it starts. The backoffice admin UI reads them from `GET /api/admin/custom-collections`, which answers logged-in users only (401 otherwise); a tab opened on the login page reloads once after login to show them. `GET /configs/custom-collections` and `CUSTOM_COLLECTIONS_CONFIG_ACCESS` were removed in Mzinga 2.0 (a warning is logged if the variable is still set).

## Roles and Access

Users have one or more roles. Roles are records in the **Roles** collection (Admin group, `/api/roles`, admins only): the record ID is the role name stored on users and used in custom entity `accessByRoles`.

Built-in roles are created at startup and can't be changed or deleted:

| Role              | Can do                                                                                                                                                                                                                             | Admin panel       |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------- |
| `admin`           | Everything, including administration: users, roles, custom entity definitions, event subscriptions, DB indexes, audit log, scheduled tasks, communications.                                                                        | Yes               |
| `editor`          | Create, read, update and delete resources: content (stories, tags, media, files, videos, media galleries, collections), alerts and alert types, forms and form submissions. No administration.                                     | Yes               |
| `mzinga-owner`    | On the control-plane instance: create organizations, projects, environments and assets, and manage the ones it owns. Elsewhere, same as `public`.                                                                                  | Yes (Owners only) |
| `pipelines-admin` | Manage every pipeline and the credentials pipelines use. No other administration. See [Pipelines](#pipelines).                                                                                                                     | Yes               |
| `public`          | Frontend users, and the default for new users (including users created by SSO). Read, through the API, what isn't available to anonymous users; write nothing. Can't use the backoffice: logging in to the admin panel is refused. | No                |
| `integration`     | Applications and service accounts that load data. No global capability: grant access per collection (for example in a custom entity's `accessByRoles`).                                                                            | No                |

**Custom roles:** admins create, edit and delete them from the backoffice or the API (`POST /api/roles` with `id`, `label` and the capabilities below). Names use lowercase letters, digits and dashes and can't be changed. A role that is still assigned to a user or used by a custom entity definition can't be deleted. Changes apply without a restart (other pods pick them up within `ROLES_REFRESH_INTERVAL_MS`, default 30 seconds).

| Capability                                               | Grants                                                                                                                                                                    |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Can open the backoffice** (`adminPanel`)               | Logging in to the admin panel.                                                                                                                                            |
| **Can create, edit and delete content** (`contentWrite`) | Writing resources and reading drafts, form submissions and version history (built-in: `admin`, `editor`).                                                                 |
| **Can manage their own API key** (`apiKeySelfService`)   | Enabling, disabling and changing the user's own API key. Admins can always manage every user's key.                                                                       |
| **Can read the audit log** (`auditRead`)                 | Reading the audit log, in the backoffice and through the management API. Admins can always read it.                                                                       |
| **Can define pipelines** (`pipelines`)                   | Creating pipelines, and changing, running and deleting the ones the user owns (built-in: `admin` and `pipelines-admin`, for every pipeline). See [Pipelines](#pipelines). |

The management API lists roles read-only: `GET /api/management/v1/roles` (built-in and custom roles with all their capabilities) and `GET /api/management/v1/roles/:id`, for admins.

A role without capabilities grants nothing on its own: use it in custom entity `accessByRoles`. Only admins can change a user's roles. A user can't be given a role that doesn't exist; roles from single sign-on that don't exist in Mzinga are ignored (logged as a warning).

**Removed variables.** Mzinga apps 2.0 no longer reads `PAYLOAD_PUBLIC_ADDITIONAL_ROLES`, `PAYLOAD_PUBLIC_ADMIN_PANEL_ROLES`, `PAYLOAD_PUBLIC_CONTENT_WRITE_ROLES` or `PAYLOAD_PUBLIC_API_KEY_SELF_SERVICE_ROLES`: roles and their capabilities live only in the `roles` collection. Their values are copied there once, at the first start of 2.0 (see [Upgrading from 0.x](#upgrading-from-0x)), and a warning is logged while they're still set.

### Accounts that expire

An administrator can give a user an **Account expires** date (`accountExpiresAt`), for example for a contractor. From that moment the person can't use Mzinga in any way: login, the user's own API key, open sessions, external provider and [connected assistants](#mcp-server-for-ai-assistants) are all refused.

- Nothing is deleted or reset. **A later date, or none, lets the person in again** with the same password, second step and API key.
- To lock somebody at once, set the date to now. It counts from the next request.
- With the right password, `POST /api/users/login` answers `403` with the reason. It is in the [audit log](#audit-log) as `login-failed` with `account-expired`.
- Only administrators can change the date, and not the one of their own account, so the last administrator can't be locked out by mistake.
- [API clients](#api-clients-application-credentials) that the person made go on working: they have their own expiry date.

### Second step at login

People with a password in Mzinga can protect their account with a code: from an authenticator app (Google Authenticator, Microsoft Authenticator or any other that knows [RFC 6238](https://www.rfc-editor.org/rfc/rfc6238)), or by email. Logins with an external provider aren't touched: the provider has its own second step.

- **Each person** turns it on in the own account, and gets ten recovery codes, good once each.
- **Needs a second step at login** (`secondStepRequired`) on a [role](#roles-and-access), built-in ones too, makes it a must: who has none yet sets it up at the next login. Sessions that are open go on until they end.
- **An administrator** can turn it off for a person who lost everything, on the form of the user.
- Codes by email need a mail service (`SENDGRID_API_KEY`). Without it only the app is offered.
- After five wrong codes the account waits for 15 minutes. Changing the second step needs the password and a code. A new password through the email link doesn't log in, so the mailbox alone isn't enough.
- The secret of the app is encrypted with `MZINGA_SECRETS_KEY` (see [Event subscriptions](#event-subscriptions); without it, with a key made from `MZINGA_SECRET`). Of all codes only hashes are stored, in the MongoDB collection `mzinga_second_step`, which no API shows. **After a new `MZINGA_SECRET`** recovery codes don't work any more, and without `MZINGA_SECRETS_KEY` the apps don't either: set that key before you ask people to use an app.
- [API clients](#api-clients-application-credentials) have no second step.

**Your own login form.** `POST /api/users/login` answers `401` when more than the password is needed, with `errors[0].data.secondStep`:

| Answer                                     | What to do                                                                                                                                                                                                                                                                    |
| ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `{ "needs": "code", "methods": ["app"] }`  | Ask for the code, and send the login again with `secondStepCode` (a code of the app, of the mail, or a recovery code)                                                                                                                                                         |
| `methods` has `email`, and no `sent`       | Send the login again with `"secondStepMail": true` to have a code sent by email                                                                                                                                                                                               |
| `{ "needs": "setup", "setupTicket": "…" }` | The role needs it and it isn't set up: send the person to the login page of the backoffice, or use `POST /api/users/second-step/start` (`setupTicket`, `method`) and `/confirm` (`setupTicket`, `method`, `code`), and log in again with the `secondStepTicket` of the answer |

In GraphQL, send the code in the header `x-mzinga-second-step`. A status `429` means too many wrong codes.

### Privileged identity management

Off by default. `PRIVILEGED_IDENTITY_MANAGEMENT_ENABLED=true` (in the Helm chart `privilegedIdentityManagement.enabled`) protects what administrators can do, also when somebody else gets hold of an open login. Set it for **every** Mzinga process, the API ones too: otherwise the others don't ask. With it:

- **The role `admin` needs a [second step at login](#second-step-at-login).** Who has none sets it up at the next login. Whoever is logged in goes on, but can't administer anything before the setup.
- **Each administration action asks for a new code:** creating, changing, deleting or restoring users, roles, access rules, API clients and their keys, custom entities, event subscriptions, pipelines and their credentials, scheduled tasks and database indexes; turning off the second step of somebody; ending the sessions of others; a restart. The administrator's own account counts, too. Content doesn't ask.
- **Every administrator gets an email** after each one: who, what (records and names of fields, no values), when and from where. Mzinga writes it as a **Communication**, so it is kept there. Accounts that have [expired](#accounts-that-expire) get none.

Good to know:

- **A code works once.** An app shows a new one every 30 seconds, so two changes in a row have to wait for it. One request that changes many records, such as an import, asks once. A code is also used up when Mzinga then refuses the change, for example for a value that isn't valid.
- **API keys and [assistants](#mcp-server-for-ai-assistants) can't administer any more,** also with the role `admin`: they can't confirm. They still read, and work with content. Automations that change users, roles or custom entities need the setting off.
- **People with another role,** such as `pipelines-admin`, aren't asked and cause no email.
- **External providers:** they do the second step at login. Mzinga then sends the codes for the changes by email.
- **Needs a mail service** (`SENDGRID_API_KEY`). Without it nobody gets the emails, and administrators with an external provider can't confirm. An email that can't be sent doesn't undo the change; the log says so.
- **The last administrator lost the phone and the recovery codes?** Turn the setting off, and on again after the new setup.
- Wrong codes are in the [audit log](#audit-log) as `confirmation-failed`, and count towards the lock of 15 minutes.

**With the API.** A refused action answers `403` with `errors[0].data.privileged`: `needs` is `code` (send the same request again with the code in the header `x-mzinga-second-step`), `setup` (no second step yet) or `person` (an API key or assistant). `sent: true` says that a code was sent by email; `POST /api/users/privileged-code` sends one to somebody who has both ways.

### Sessions

**Your account > Sessions** in the backoffice (`/admin/sessions`) shows every place where a person is logged in: how they got in (password, with which second step, or external provider), when, from which IP address, with which browser and system, and when it was last used. Each person sees and ends the own sessions. Administrators see and end those of one person or of everybody.

- **An ended session is over with the next request,** on every instance. A logout now ends the session as well, not only the cookie in that browser.
- **End all** also disconnects the [AI assistants](#mcp-server-for-ai-assistants) that work with the account, and refuses older logins that Mzinga hasn't seen since the upgrade.
- **After the upgrade** nobody has to log in again: an open login becomes a session with its first request. How it began isn't known then; the same goes for a login through a link for a new password.
- **API keys have no session.** Turn off the key of a user on the form of the user, or give the account an [expiry date](#accounts-that-expire). A new password doesn't end the sessions: do it on the page.
- **External providers:** ending a session refuses its token in Mzinga. The person can log in again as long as the provider lets them. A client that gets a new access token from the provider starts a new session with it.
- **Stored** in the MongoDB collection `mzinga_user_sessions`, which no API shows: tokens as hashes only, with IP address and browser, which are personal data. A session is removed when its last token is over, that is 2 hours after the last renewal with Mzinga's own logins.
- Ended sessions are in the [audit log](#audit-log) as `session-ended` and `all-sessions-ended`.

| Request                            | What                                                                                                                    |
| ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `GET /api/users/sessions`          | The own sessions and assistants. `page`; for administrators `user` (ID) or `everybody=true`                             |
| `POST /api/users/sessions/:id/end` | Ends one                                                                                                                |
| `POST /api/users/sessions/end-all` | Ends all of the own. Body: `keepThisOne: true` leaves the one that asks; for administrators `user` or `everybody: true` |

An API client with the role `admin` can use them, too, and has to name `user` or `everybody`.

### Audit log

Mzinga records changes to every collection, logins and operations in the **Audit log** collection (Admin group, `audit-log`). Nobody can create, change or delete entries through the API, GraphQL or the backoffice, admins included: only Mzinga writes them.

- **Changes:** creates, updates and deletes in every collection, custom entities included. Not recorded: Mzinga's own technical records (view preferences, running instances, delivery queue), saves that change nothing, and reads unless you turn them on.
- **Reads:** off by default. With `AUDIT_LOG_READS=true` (chart value `auditLog.reads`), each request of a logged-in user or an API client that reads records gives one `read` entry: the record, or for a list the names of the fields it was filtered by, the number of results and up to 100 of their IDs. Not recorded: anonymous reads, your own account, related records loaded with the ones asked for, version history and downloads of files. Expect many entries: one page of the backoffice reads several collections.
- **Accounts:** `login`, `login-failed`, `logout`, `password-changed`, `password-reset-requested`, `password-reset`, `account-unlocked`, `session-ended`, `all-sessions-ended`, for passwords and single sign-on. Calls with an API key or a bearer token aren't logins; the changes they make are recorded with their name.
- **Failed logins** name the account only when it exists: the text typed is never recorded. Each instance records up to 60 a minute, then one `login-failed-skipped` entry with the number left out.
- **Operations:** instance restarts, signing secret rotations, test events, delivery replays, reads of delivery bodies, and pipeline runs started by hand.
- **Each entry:** time, action, collection and document ID, outcome, actor (user, API client, system or anonymous), origin and correlation ID (from `X-Correlation-Id`, or the trace ID), what changed, and details.
- **Values:** old and new values are recorded for administration collections, and for `roles` and `accountExpiresAt` on users. For content, only the names of the changed fields are, because content can hold personal data and an entry can't be corrected. If you need a value, look it up in a point-in-time restore of the database. Secrets (keys, passwords, tokens, signing secrets) are always shown as `[redacted]`. Long values are cut at 300 characters; for custom entity definitions, `details.definitionChanges` lists what changed field by field, and a deletion keeps the whole definition in `details.definition`.
- **Administration entries** (`administration: true`): changes to administration collections, operations, and on users new and deleted accounts, roles, expiry dates, API keys and passwords set by someone else. Entries written before Mzinga apps 2.4 are all administration entries.
- **Reading:** admins and roles with **Can read the audit log**, in the backoffice, with filters by collection, by type of operation and for administration only. Or with `GET /api/management/v1/audit-log` (filters `action` and `collection`, each with one or more values separated by commas, `administration`, `documentId`, `actor`, `outcome`, `correlationId`, `since`, `until`; newest first) and `GET /api/management/v1/audit-log/:id`.
- **Retention:** `AUDIT_LOG_RETENTION_DAYS` (default 365; `0` keeps entries forever). It applies to entries written after the change.
- **Admin operations:** the `admin-operations` collection was removed in Mzinga apps 2.0. Its records are copied into the audit log once at startup (see [Upgrading from 0.x](#upgrading-from-0x)).

#### Sending it to a SIEM

With `AUDIT_LOG_STDOUT=true` (off by default; chart value `auditLog.stdout`), Mzinga also writes each entry to standard output, as one JSON object on one line. A log aggregator collects them with the other logs; `"type": "mzinga.audit"` tells them apart.

```json
{
  "type": "mzinga.audit",
  "version": 1,
  "id": "[ID]",
  "time": "2026-12-27T10:00:00.000Z",
  "tenant": "demo",
  "action": "login",
  "collection": "users",
  "documentId": "[ID]",
  "outcome": "success",
  "administration": false,
  "actor": { "type": "user", "id": "[ID]", "label": "user@example.com" },
  "origin": "user:[ID]",
  "details": { "method": "password" }
}
```

- **After the commit:** a change that is rolled back gives no line. If a pod is killed at that moment, the line can be missing while the entry is in the database, which is the complete record.
- **At most 16 KB:** container runtimes split longer lines. A longer entry is written without `changes` and `details`, with `"truncated": true`; its `id` leads to the full entry.
- **Independent of `PAYLOAD_LOG_LEVEL`.**
- **Personal data:** lines hold names or email addresses of users. Consider it for access to the aggregator and its retention.

### Publishing each language on its own

Stories are on a site only in the languages they are published in. A story that is published only in English isn't in the Italian list, its Italian address answers `404`, and as a related document only its ID is there.

In the backoffice, choose the language at the top. **Publish Italian** publishes the texts of that language; changes in the others stay a draft. **Publish all languages** publishes every language that has a title. The sidebar shows the state of each language, and takes one off the site.

A custom entity does the same with drafts, a localized field and this in its definition:

```json
{ "custom": { "publishByLanguage": true } }
```

| Request                                                           | Effect                                                                                                       |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `PATCH /api/stories/<id>?locale=it` with `"_status": "published"` | Publishes Italian                                                                                            |
| the same with `&publish=all`                                      | Publishes all languages with a title                                                                         |
| the same with `&publish=remove`                                   | Takes Italian off the site; its text stays as a draft. The last language unpublishes the document            |
| `"_status": "draft"` without `draft=true`                         | Unpublishes every language                                                                                   |
| `GET /api/stories/<id>/languages`                                 | State of each language: `published`, `changed`, `draft` or `empty`. For logged-in users who may see versions |

- **`publishedLanguages`** in each document says where it is published. Mzinga sets it.
- **Shared content:** blocks, images, dates and other fields without a language are the same everywhere. They are published with the next language, whichever it is.
- **A single missing text** still falls back to the default language.
- **Who sees what:** the rule is for anonymous readers, and for logged-in users who only see published documents. A request with `locale=all` gets the document with the texts that are published.
- **Documents from before 2.5** are on the site in the languages with a title, without a migration.
- **Restoring a version** brings back the languages that it had.

### Restarting an instance

The **Restart instance** button on the dashboard (admins) and `POST /api/management/v1/instances/restart` (management API, admins; `POST /api/admin/restart-instance` was removed in Mzinga apps 2.0) do a rolling restart of the tenant's Mzinga Deployments, the same as `kubectl rollout restart`: pods are replaced one at a time, so with two or more replicas there is no downtime. The response (`202`) carries an `operationId`, and every restart is recorded in the audit log.

This needs Kubernetes and the Helm chart's restart permission (`restart.enabled`, on by default), which gives api and backoffice a ServiceAccount allowed to `get` and `patch` only their own Deployments (`MZINGA_RESTART_DEPLOYMENTS`). Without it, the endpoint answers `501` and the button says to restart the Deployments by hand.

### API clients (application credentials)

Applications and integrations authenticate as **API clients** (Admin > API clients, `/api/api-clients`, managed by admins only), not as users: an API client has a name, roles and a key, but no email, no password, and can never open the backoffice.

1. An admin creates the client with the roles it needs (default `integration`).
2. **Generate new key** in the backoffice, or `POST /api/api-clients/<id>/rotate`, returns the key **once**. Mzinga stores only a hash of it.
3. The application sends `Authorization: api-clients API-Key <key>`.

| Action  | Backoffice                                                          | API (admins)                                                                                                 |
| ------- | ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Rotate  | **Generate new key**, with the hours the previous key keeps working | `POST /api/api-clients/<id>/rotate` with `{"graceHours": 24}` (0 to 168; 0 revokes the previous key at once) |
| Revoke  | **Revoke key**                                                      | `POST /api/api-clients/<id>/revoke`                                                                          |
| Suspend | untick **Enabled**                                                  | `PATCH` with `{"enabled": false}`                                                                            |
| Expire  | **Expires at**                                                      | `PATCH` with `{"expiresAt": "<ISO date>"}`                                                                   |

A disabled, expired or revoked key is refused and the request continues as anonymous. **Last used at** is updated at most once a minute. A client reads its own record at `GET /api/api-clients/me`.

**OIDC service accounts.** A service account of the OIDC provider (a Zitadel machine user, or a Keycloak client with service accounts enabled) can act as an API client with its own access token, `Authorization: Bearer <token>`, instead of a key. Open the client's **OIDC service account** section and set the provider's **Issuer** (the token's `iss`) and the account's **Subject** (its `sub`: the Zitadel machine user ID, or the ID of Keycloak's `service-account-<client>` user). The token is checked like any bearer token (`OIDC_AUDIENCE` must be set, see the OIDC plugin), then the client's roles apply, not the token's. A disabled or expired client is refused, as is a service account linked to more than one client. Without a linked client, service-account tokens are refused.

**User API keys (off by default since Mzinga apps 2.0).** Applications use API clients. `MZINGA_PUBLIC_USER_API_KEYS_ENABLED=true` (or the 0.x name `PAYLOAD_PUBLIC_USER_API_KEYS_ENABLED`) turns user keys back on for one more major; it must be set for the backoffice build too, which shows the key fields. With it, `Authorization: users API-Key <key>` authenticates as the user that owns it, only while the user's **Enable API Key** is ticked. Only admins can issue, change or disable keys, unless one of the user's roles can manage its own API key. Each user key logs a deprecation warning once per process. At its first start, Mzinga apps 2.0 gives every user with an enabled key an API client `user:<email>` with the same roles and the **same key**, so integrations change only the header (see [Upgrading from 0.x](#upgrading-from-0x)). The script does the same by hand, or as a dry run:

```bash
npm run apikeys:migrate                                   # dry run
npm run apikeys:migrate -- --apply                        # creates "user:<email>" clients with the same roles
npm run apikeys:migrate -- --apply --disable-user-keys    # and turns the users' keys off
# in the container: MZINGA_CONFIG_PATH=dist/mzinga.config.js node dist/scripts/migrateUserApiKeys.js
```

### Custom entity access

A custom entity definition sets access per operation (`create`, `read`, `update`, `delete`, `readVersions`, `unlock`) with:

- `accessByRoles`: a list of roles per operation, for example `"update": ["admin", "editor"]`. Admins aren't added automatically. Saving a definition with a role that isn't configured fails.
- `safeAccess`: a function written as a string, for example `"read": "({ req }) => Boolean(req.user)"`. It can return a query to filter records. If both set the same operation, `accessByRoles` wins.

Fields accept `safeAccess` with `read`, `create` and `update`, including fields inside groups, arrays, rows and tabs, and fields added with `extends`. Admin panel conditions (`safeAdminCondition`, `admin.hidden`) only hide things in the admin panel; they don't protect data on the API.

Operations a definition doesn't set depend on `CUSTOM_ENTITIES_DEFAULT_ACCESS`:

| Value                                    | Unset operations                                                                                                                                     |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `closed` (default since Mzinga apps 2.0) | Staff only (roles that can create, edit and delete content).                                                                                         |
| `open`                                   | The 0.x behaviour, kept for one more major: any logged-in user when the definition has no `accessByRoles`; **nobody, admins included,** when it has. |

The JSON editor offers templates that set every operation explicitly ("staff" means `admin` and `editor`):

| Template                                                | Access                                                                                                               |
| ------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| Simple                                                  | Logged-in users read; staff create and update; admins delete.                                                        |
| Simple Public                                           | Same, but anyone reads, anonymous users included.                                                                    |
| Advanced: versioning                                    | Version history that staff can view and restore; no draft or published status.                                       |
| Advanced: versioning and published status               | Drafts and publishing; non-staff see published records only.                                                         |
| Advanced: versioning, published status and private flag | Anonymous users see published, non-private records; logged-in users see all published records; staff see everything. |
| Field permissions: staff-only fields                    | Public records; some fields returned to and writable by staff only.                                                  |
| Field permissions: members-only fields                  | Public records; one field returned to logged-in users only.                                                          |
| Field permissions: owner field                          | Users create records and see only their own; the owner is set automatically.                                         |
| Extension entity                                        | Adds fields and rules to an existing collection.                                                                     |

**Forms:** anonymous users read published, non-private forms whose publish date has passed; other logged-in users read published forms. Anyone can submit a form. Only staff (roles that can create, edit and delete content) can read or delete submissions, and nobody can change them. Extension definitions on `forms` or `form-submissions` still override these rules.

### Permissions matrix

**Access control > Permissions** in the backoffice, or `GET /api/admin/permissions`, shows what each role can do in every collection (built-in, plugin and custom entity) and on every field. Admins only (users or API clients with the `admin` role). Read-only.

Mzinga computes it from the running configuration: it calls each access function as a user that has only that role, and once without a user (anonymous). It can't drift from the code or the custom entity definitions.

| Result               | Meaning                                                                                                                                                                         |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `allowed` / `denied` | The access function returned true / false.                                                                                                                                      |
| `filtered`           | It returned a query: the role sees or changes only the matching records (`where` holds the query). Rules that depend on the user, such as "own records", show up as `filtered`. |
| `inherit`            | A field without its own rule: it follows the collection.                                                                                                                        |
| `error`              | The access function threw or didn't answer within 2 seconds.                                                                                                                    |

Field results are computed without a record, so field rules that depend on the record show their result for a new one. The response also lists, for each role, how many users and API clients hold it; roles that a custom entity uses but that don't exist in Admin > Roles are listed with `known: false`.

```bash
curl -H "Authorization: api-clients API-Key [API_KEY]" "https://tenant.example.com/api/admin/permissions?role=editor&collection=stories"
```

`role` and `collection` are optional filters. The response has `roles` (id, label, `builtIn`, `known`, `users`, `apiClients`) and `collections`, each with `operations` and `fields[].operations`, where each operation maps a role name (or `_anonymous`) to a result. Cells changed by an access rule carry `restrictedBy`.

### Access rules (restrictions without a release)

**Admin > Access rules** (`/api/access-rules`, admins only, with version history) lets admins narrow access on top of what the code and the custom entity definitions allow. A rule can only **restrict**: it never grants access.

| Field                           | Meaning                                                                                                                                                                                         |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `collectionSlug`, `operation`   | What the rule applies to: `create`, `read`, `update`, `delete`, `readVersions` (collections with versions), `unlock` (auth collections).                                                        |
| `field`                         | Optional field path (`price`, `meta.note`, `items.sku`): the rule then applies to that field only, for `create`, `read` or `update`.                                                            |
| `roles`                         | Empty: everyone except admins, **anonymous requests included**. Otherwise callers (users or API clients) holding one of the roles; tick **Also applies to anonymous requests** to include them. |
| `effect`                        | `deny`, or `filter` with a query in `where` (read, update, delete, readVersions; not on fields).                                                                                                |
| `enabled`, `description`, `key` | `key` is the stable name used by export and import; generated when empty.                                                                                                                       |

How rules combine with the code: the result is the code's result **and** every matching rule. A `deny` wins; filters are added to the code's own query with `and`. Rule order doesn't matter.

Safeguards:

- Rules never apply to callers with the `admin` role, and can't target `users`, `roles`, `api-clients` or `access-rules`, so admins can't be locked out.
- **Preview the effect** on the rule form (or `POST /api/access-rules/preview` with the rule) shows the permission cells the rule would change, without saving.
- Filters are checked on save: their form and operators, and once against the collection for the names of the fields. A rule with a wrong filter that was saved by an older version still counts, but limits less than it should: the log names it. Filters use fixed values. For `readVersions`, use version paths: `{"version.isPrivate": {"equals": false}}`.
- Read rules can't target a required, non-localized field without its own read rule: GraphQL declares it always present, so hiding it would break GraphQL responses (allowed when GraphQL is disabled).
- Local API calls with `overrideAccess` (webhooks, seeds, migrations, scripts) skip access functions, so they skip rules too.

Rules apply without a restart; other pods pick them up within `ACCESS_RULES_REFRESH_INTERVAL_MS` (default 30 seconds). Only the access functions a rule targets are touched: with no rules, access works exactly as before. If the rules can't be loaded at startup, `/probes/ready` answers 503 until they can. **Downgrading** to a version without access rules drops the restrictions silently: disable or export them first.

**Export and import** (admins), for backups and GitOps:

```bash
curl -H "Authorization: api-clients API-Key [API_KEY]" https://tenant.example.com/api/access-rules/export > rules.json
curl -X POST -H "Authorization: api-clients API-Key [API_KEY]" -H "Content-Type: application/json" \
  -d @rules.json https://tenant.example.com/api/access-rules/import
```

Import matches rules by `key`: new keys are created, changed ones updated. Add `"mode": "replace"` to delete the rules whose key isn't in the file, and `"dryRun": true` to see what would change. Every rule is validated first; if one is invalid, nothing is imported.

**Custom entity slugs:** a custom entity can't use the slug of a built-in or plugin collection (for example `access-rules` or `roles`). An existing one that does is skipped at startup, with an error in the log, instead of stopping the instance. Two definitions can't share a slug either, drafts and extensions included: the second one is refused with `409`. Definitions that already share one still work as before and can be edited; rename one of them.

### Custom entity changes without a restart

Publishing, changing or deleting a custom entity definition (**Admin > Custom Entities**, `/api/customEntities`) takes effect on every instance within about a second, without a restart: REST, GraphQL, webhooks, audit, access rules and the export endpoint follow. Each instance follows a change stream on the definitions and also checks every `CUSTOM_ENTITIES_SYNC_INTERVAL_MS` milliseconds (default `30000`; `0` disables the check). Until an instance has loaded the definitions at startup, `/probes/ready` answers 503.

- **Restart needed:** auth and upload entities, extension (`extends`) definitions, and the plain entities they reference are read at startup only. A change to them is applied at the next restart:
  - every definition read through the API carries `applyStatus` (`applied`, `pending` for a few seconds, `pendingRestart`, `draft`, or `unknown` without instance reports) and `restartRequired`. Wait for `applied` before creating what depends on a new entity;
  - the backoffice shows the definitions that wait for a restart (dashboard and Custom Entities list) with a **Restart now** button for admins. It says what each change is: a new definition isn't active yet, a changed one still runs in its previous version, and a deleted one stays active until the restart;
  - API clients call `POST /api/management/v1/instances/restart` once after their changes, or add `restart=true` to the write (`POST`, `PATCH` or `DELETE` on `/api/customEntities`): the response's `restart` says whether a restart started (`not_needed`, `not_supported` without the chart's restart permission);
  - `GET /api/management/v1/instances` (admins) lists the running instances and the pending definitions. Instances report what they serve every `INSTANCE_HEARTBEAT_INTERVAL_MS` milliseconds (default `15000`) in the `admin-instances` MongoDB collection.
  - Restarts are never automatic.
- **Relationships:** an entity can only point to collections that exist. A definition can't be deleted while another definition references it: remove the relationship first.
- **Deleted definitions can be restored.** Deleting a definition removes the collection from the APIs, not its records: they stay in the database and are served again when the definition is back. The audit log keeps the whole deleted definition for `AUDIT_LOG_RETENTION_DAYS`. To bring it back, open **Deleted definitions** above the Custom Entities list and choose **Restore**, or call `POST /api/management/v1/entities/<slug>/restore` (add `?restart=true` if it needs a restart). `GET /api/management/v1/entities/deleted` lists what can be restored. Definitions deleted before Mzinga apps 2.1 weren't recorded and can't be restored this way.
- **Admin UI:** the backoffice reads the definitions when the page loads; reload the page to see a new entity.
- **Cache plugin:** entities added this way aren't cached by the Redis cache plugin (they're always read from the database).
- `CUSTOM_ENTITIES_LIVE_REGISTRATION=false` turns this off: every definition is read at startup, as in 0.x, and changes need a restart.

### Managing custom entities with the API

The management API creates, changes and deletes definitions, for scripts, pipelines and the operator. Admins only (users or API clients with the `admin` role), on the backoffice deployment:

| Request                                                                       | What it does                                                          |
| ----------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| `GET /api/management/v1/entities`                                             | Lists the definitions (`status`, `limit`, `page`)                     |
| `POST /api/management/v1/entities`                                            | Creates one                                                           |
| `GET`, `PUT`, `DELETE /api/management/v1/entities/<slug>`                     | Reads, creates or replaces, deletes one. `PUT` can be repeated safely |
| `GET /api/management/v1/entities/<slug>/status`                               | Says whether every running instance serves the current revision       |
| `GET /api/management/v1/entities/deleted`, `POST .../entities/<slug>/restore` | Lists deleted definitions, restores one                               |

```bash
curl -X PUT "$MZINGA_URL/api/management/v1/entities/books?dryRun=true" \
  -H "Authorization: api-clients API-Key $API_KEY" -H "Content-Type: application/json" \
  -d '{"name":"Books","definition":{"fields":[{"name":"title","type":"text"}]}}'
```

- **Try first:** `dryRun=true` runs every check and answers with what would change, without saving: each change to a field or setting, how many documents hold a value it would drop, and whether a restart is needed.
- **Destructive changes need a confirmation.** Removing a field, changing its type, removing options that documents may use, or deleting an entity that has documents is refused with `409` (`destructive_change`) and the plan. Add `allowDestructive=true` to confirm. The backoffice and `/api/customEntities` don't ask for it.
- **Wait for it:** a write answers with the `revision`. Poll `/status` until `converged` is `true` before creating documents. `applyStatus: "pendingRestart"` means that it needs a restart: add `restart=true` to the write, or call `POST /api/management/v1/instances/restart`.
- **Drafts:** send `"status": "draft"` to save without publishing. A draft of a published definition doesn't replace it.
- **Concurrent edits:** send the `ETag` of a read back as `If-Match`; the write is refused with `412` if someone changed the definition in between.
- A slug can't be changed: create the entity with the new slug, move the documents, then delete the old one.

### API description (OpenAPI)

`GET /api/openapi.json` describes the content API in OpenAPI 3.0: collections, custom entities (also without a restart) and globals. Use it to import the API into tools like Postman or to generate a client; for TypeScript there is an [SDK](#typescript-sdk).

- It needs a login or an API client key, and shows each caller only the collections, operations and fields they have permission for. Don't share it between users through a cache.
- It is served in the `backoffice` and `api` modes.
- The management API has its own description: `GET /api/management/v1/openapi.json`.

**Documentation page:** the backoffice serves both descriptions in Swagger UI on `/api-docs` (**API > Documentation** in the menu).

- Only logged-in admins and editors can open it. Editors see the content API, admins also the management API.
- **Try it out** sends real requests with your own session and permissions: a `DELETE` there deletes the document.
- The page and its files come from the backoffice itself, so it also works without internet access. The `api` and `realtime` modes don't serve it.

See [OpenAPI](https://docs.mzinga.io/rest-api/openapi) in the documentation, also for describing your own endpoints.

### TypeScript SDK

[`@mzinga/sdk`](https://www.npmjs.com/package/@mzinga/sdk) is a typed client for the content API, for websites and integrations. Generate the types of your instance, custom entities included, with the key of your application's [API client](#api-clients-application-credentials):

```sh
npm install @mzinga/sdk
MZINGA_API_KEY=[API_KEY] npx mzinga-sdk generate --url "$MZINGA_URL" --out src/mzinga-types.ts
```

```ts
import { createClient } from "@mzinga/sdk";
import type { Collections, Globals } from "./mzinga-types";

const mzinga = createClient<Collections, Globals>({
  url: process.env.MZINGA_URL,
  apiKey: process.env.MZINGA_API_KEY, // server code only
});
const { docs } = await mzinga.find("stories", { limit: 10 });
```

The types hold only what that API client can use. `--check` fails in CI when they are out of date. See [TypeScript SDK](https://docs.mzinga.io/rest-api/sdk).

### MCP server for AI assistants

Assistants that speak the [Model Context Protocol](https://modelcontextprotocol.io) can connect to `/api/mcp` of the backoffice (`MZINGA_MODE=backoffice`; Streamable HTTP, protocol versions 2025 and 2026-07-28). It is **off by default**: turn it on with `MCP_BACKOFFICE_ENABLED=true`.

- **A person's assistant:** give the assistant the address `https://<backoffice>/api/mcp`. The browser opens Mzinga's own login page (with the button of the external provider, where there is one), then Mzinga asks whether this assistant may work for the person: only look, also change content, or everything the person can do.
  - The assistant works with the person's roles and access rules, never more. A removed role, a deleted user or a new password counts at once. It never sees the password.
  - **Admin > Connected assistants** lists them: people see their own, admins all. Deleting one ends its access at once. Unused for 30 days, it ends by itself. The audit log has the person, and the name of the assistant.
  - Only people who can open the backoffice can connect one.
  - **Technically:** OAuth 2.1 authorization code with PKCE. The assistant identifies itself with a [Client ID Metadata Document](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization/client-registration), so nobody registers it; Mzinga reads that document from the internet over https, never from an internal address. Dynamic client registration isn't offered. Access tokens last one hour, only `/api/mcp` accepts them, and only their hashes are stored. `PAYLOAD_PUBLIC_SERVER_URL` must be the public https address of the backoffice, and `/.well-known/oauth-protected-resource` and `/.well-known/oauth-authorization-server` must reach it.
- **An automation:** send `Authorization: api-clients API-Key <key>`. A login cookie or token isn't accepted. **Access through MCP** on the [API client](#api-clients-application-credentials) says what it may do (none, read, content, administration); it is _None_ until an admin changes it, and it never gives more than the roles.
- **Structure of the API:** `list_collections`, `describe_collection` and `get_openapi` describe what the client's roles allow, never content; `who_am_i` says who the client is. To build a site on Mzinga, use a client with the roles of the site and the level _read_.
- **Documents of every collection,** custom entities included. The list comes from the running configuration, as in the [API description](#api-description-openapi), so a custom entity is there as soon as it is published, for the callers whose roles allow it.
  - **Read** (level _read_ or more): `search_documents`, `get_document`, `list_versions` and `read_file` (texts and images up to 5 MB).
  - **Change** (level _content_ or more): `save_document` and `upload_file` (up to 10 MB) save a draft where the collection has drafts, `publish_document` publishes and unpublishes, also [each language on its own](#publishing-each-language-on-its-own), `restore_version` and `delete_document`. What makes something public or takes it away needs the `updatedAt` of the document as it was read, so nobody's newer change is lost.
  - **Records of administration** (level _administration_): `preview_record_change` and `apply_record_change` for users, organizations, projects, environments, assets, scheduled tasks, database indexes and communications.
  - **Logins stay out:** no passwords, no keys, no email address of an existing user. A new user gets a password that nobody knows, and sets one with _Forgot password_. Hidden fields are never shown and can't be used to search.
- **Operations** (admins): `read_audit_log` (also roles that can read the audit log), `list_deliveries`, `get_delivery_stats`, `list_instances`; with the level _administration_ also `replay_delivery` and `restart_mzinga`, which restarts only with the code of its first call.
- **Help:** `read_help` gives the assistant the [help pages](#help-pages), one part at a time.
- **Administration tools** (API clients with the `admin` role):
  - **Read** (level _read_ or more): `list_roles`, `list_access_rules`, `list_event_subscriptions`, `list_event_types`, `list_custom_entities`, `get_custom_entity`.
  - **Change** (level _administration_): for each of `role`, `access_rule`, `event_subscription` and `custom_entity`, `preview_<name>_change` says what a change would do, and `apply_<name>_change` makes it. Applying needs the code of the preview, which lasts 15 minutes and is only good for the same client, the same change and an unchanged record.
  - A new custom entity is saved as a draft, and published with a second change. A change that loses data needs `acceptDataLoss`, and a restart starts only with `restart`.
  - **Secrets stay out:** signing secrets are never shown, addresses are shown without user name, query and fragment, and an address that has them is refused: type it in the backoffice.
  - **Pipelines** (also with the `pipelines-admin` role, where pipelines are turned on): `list_pipelines`, `get_pipeline`, `list_pipeline_credentials`, `describe_credential_types`, `describe_connectors`, `list_pipeline_runs` and `get_pipeline_run`; with the level _administration_ also preview and apply for `pipeline` and `pipeline_credential`, `try_jsonata`, and `control_pipeline_run`, which starts, repeats or stops a run.
  - **Jira, Azure DevOps, GitHub, GitLab, Microsoft Teams and Slack:** the assistant asks only simple questions (`guide` and `answers`) and gives the person the address of a page that shows every click, see [Pipeline credentials](#pipeline-credentials).
  - A new pipeline is saved disabled, and enabled with a second change. A new credential is saved **without its secret**: the answer has the address where a person enters it, and no pipeline that uses it can be enabled before.
  - The audit log has every change with the API client, `via: mcp` and the tool.
- **Web pages:** requests with an `Origin` other than Mzinga's own address are refused. Add others to `MCP_ALLOWED_ORIGINS`, separated by commas.

## Help pages

The backoffice has a help page for everything an administrator sets up. A link above each list and at the top of each form opens it:

| Page                                                              | What it explains                                                                                                |
| ----------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| Custom entities                                                   | The syntax of a definition, every type of field, and which changes need a restart                               |
| Users, Roles, API clients, Access rules, Permissions              | Who may do what; for access rules, filters with their effect on sample documents                                |
| AI assistants                                                     | How to connect one, what to ask, and how to stay safe                                                           |
| Audit log, Event subscriptions, Database indexes, Scheduled tasks | What they do and how to set them up                                                                             |
| Pipelines, Pipeline credentials, JSONata                          | Every option, how to sign in to each system step by step, and whole pipelines such as the automatic translation |

They are at `/assets/help/<page>.html` on the backoffice, in English, and need no login. The texts are in `src/help/pages`: the unit tests check their samples against the real forms, so a change that makes a page wrong is noticed.

## Deployment modes

One image, three ways to run it. `MZINGA_MODE` chooses what a process serves:

| `MZINGA_MODE`          | Admin UI | REST and GraphQL | Management API (`/api/management/v1`) | WebSockets |
| ---------------------- | -------- | ---------------- | ------------------------------------- | ---------- |
| `backoffice` (default) | yes      | yes              | yes                                   | no         |
| `api`                  | no       | yes              | no                                    | no         |
| `realtime`             | no       | no               | no                                    | yes        |

A single process (local, Docker Compose) keeps the default. In a cluster, the backoffice host runs `backoffice`, the public API host `api`, and the WebSocket host `realtime`; the Helm chart sets this per deployment. Health probes (`/probes/health`, `/probes/ready`) answer in every mode. An unknown value stops the process at start.

A `realtime` process only reads: it doesn't run the scheduled tasks, the upgrade migrations from 0.x, the custom entity file import or the outbox relay, and doesn't write an instance heartbeat. `api` and `backoffice` processes start everything, as before.

### Behind a proxy

Mzinga limits requests per client address (10,000 every 10 seconds per process). `MZINGA_TRUST_PROXY` says how many reverse proxies in front of it append to `X-Forwarded-For`, so the limit applies to the client and not to the proxy:

- `1` (default, also `true`): one ingress or load balancer, as with the Helm chart.
- `2` or more: other proxies in front of the ingress, when every one of them appends to the header.
- `0` (also `false`): clients connect to Mzinga directly, as with Docker Compose.

With a CDN in front of ingress-nginx, keep `1` and let the ingress find the client address: by default it sends the CDN's address as the client. Set `use-forwarded-headers: "true"` and `proxy-real-ip-cidr` with the CDN's address ranges in the ingress-nginx ConfigMap.

Don't set more hops than there are: clients could then choose the address they are counted under. Any other value stops the process at start.

### Real-time (`MZINGA_MODE=realtime`)

Clients connect with [Socket.IO](https://socket.io/docs/v4/client-api/) and subscribe to collections. Every change is read back through the same pipeline as the REST API, with the client's credential: a client gets exactly what the same request to the frontend API returns (access rules, field access, hooks, localization; for collections with drafts, published versions only). Anonymous clients get what anonymous requests see.

```js
import { io } from "socket.io-client";

const socket = io("https://ws.tenant.example.com", {
  // token: "JWT <token>", "Bearer <OIDC access token>" or "api-clients API-Key <key>"; omit it for anonymous.
  // locale: optional, as ?locale= on the REST API.
  auth: { token: "JWT <token>", locale: "it" },
});
socket.on("connect", async () => {
  const { subscribed, refused } = await socket.emitWithAck("subscribe", [
    "alerts",
  ]);
});
socket.on("alerts", (doc) => {}); // created or changed, same shape as GET /api/alerts
socket.on("alerts:delete", ({ id }) => {}); // deleted, or no longer visible to this client
socket.on("unauthorized", () => {}); // the credential stopped working: the socket is closed
```

- **Credential:** `auth.token`, else the `Authorization` header, else the session cookie when the page's origin is in `REALTIME_ALLOWED_ORIGINS`. An invalid credential is refused at connection; credentials are checked again every `REALTIME_AUTH_RECHECK_SECONDS`.
- **Subscribing:** `subscribe` and `unsubscribe` take a collection or a list and answer with an acknowledgement. A collection is refused as `not available` (outside `REALTIME_COLLECTIONS`), `not found`, or `forbidden` (the client can't read it).
- **Deletes:** `<collection>:delete` reaches only clients that could see the document, so it doesn't reveal IDs of documents they couldn't read.
- **Changes:** from a MongoDB change stream (replica set required), resumed after a reconnection. A document that becomes visible only because time passes (for example a future publish date) isn't announced.
- **Reads:** `api` and `realtime` processes can read from the secondaries: add `readPreference=secondaryPreferred&readConcernLevel=majority` to their `MONGODB_URI` (the Helm chart does). A `realtime` process reads each change `REALTIME_READ_DELAY_MS` after it arrives, so a secondary has normally applied it. Before reading, it checks that the secondary has the document's new `updatedAt`; if not, it waits the delay again, at most twice, then reads anyway and logs a warning. The `backoffice` process reads from the primary.
- **Publish dates:** a document that becomes visible only when its `publishDate` passes (the frontend rule for anonymous readers) has no change at that moment. The `realtime` process reads it again just after the date and sends it to the clients that didn't have it. It learns the dates from the changes it sees, and from the documents with a future `publishDate` (up to 1000 per collection) when a collection gets its first subscriber.
- **Scale:** every `realtime` pod reads all changes; clients can connect to any of them. With more than one pod, use sticky sessions or the WebSocket transport only (`transports: ["websocket"]`).

| Key                             | Default      | Effect                                                                                                                              |
| ------------------------------- | ------------ | ----------------------------------------------------------------------------------------------------------------------------------- |
| `REALTIME_COLLECTIONS`          | (all)        | Comma-separated collections clients may subscribe to. Empty: any collection the client can read.                                    |
| `REALTIME_DEFAULT_COLLECTIONS`  | (none)       | Collections every socket is subscribed to when it connects, for clients that never send `subscribe`.                                |
| `REALTIME_ALLOWED_ORIGINS`      | (none)       | Origins whose session cookie is accepted on the handshake. Tokens and API keys work from any origin.                                |
| `REALTIME_AUTH_RECHECK_SECONDS` | `60`         | How often authenticated sockets' credentials are checked again.                                                                     |
| `REALTIME_WARMUP_LIMIT`         | `1000`       | Newest documents read when a client first subscribes, to know which deletes it may receive.                                         |
| `REALTIME_VISIBLE_CACHE_SIZE`   | `10000`      | Document IDs remembered per audience and collection for deletes.                                                                    |
| `REALTIME_READ_DELAY_MS`        | `2000`       | Wait after each change before reading it, so the secondaries have applied it. Counted from the change's arrival; `0` reads at once. |
| `REALTIME_PATH`                 | `/socket.io` | Socket.IO path.                                                                                                                     |

### Messages: from the WSS service to `realtime`

The separate WSS service (`mzinga-wss-publisher`, used with Mzinga 0.x) is replaced by `MZINGA_MODE=realtime` in Mzinga 2.0. Clients keep Socket.IO and the event named after the collection, but the message changes. The same alert change as in [Message samples](#message-samples-an-alert-v1-and-v2):

**WSS service (0.x):** event `alerts`, the MongoDB document as stored.

```json
{
  "_id": "6b2798db399afb85f51b78f6",
  "title": {
    "en": "Planned maintenance"
  },
  "alertType": {
    "_id": "6b2798d8399afb85f51b78f5",
    "type": "maintenance",
    "iconURL": "https://cdn.example.com/icons/maintenance.svg",
    "createdAt": "2026-12-20T08:59:04.628Z",
    "updatedAt": "2026-12-20T08:59:04.628Z",
    "__v": 0
  },
  "content": {
    "en": "The service is read-only on Sunday from 02:00 to 05:00 UTC."
  },
  "destinationURL": "https://status.example.com",
  "publishDate": "2026-12-20T09:00:00.000Z",
  "isPrivate": false,
  "createdAt": "2026-12-20T08:59:07.089Z",
  "updatedAt": "2026-12-20T08:59:12.536Z",
  "__v": 0
}
```

**`realtime` (2.0):** event `alerts`, the document as `GET /api/alerts/<id>` returns it to this client.

```json
{
  "id": "6b2798db399afb85f51b78f6",
  "title": "Planned maintenance",
  "alertType": {
    "id": "6b2798d8399afb85f51b78f5",
    "type": "maintenance",
    "iconURL": "https://cdn.example.com/icons/maintenance.svg",
    "createdAt": "2026-12-20T08:59:04.628Z",
    "updatedAt": "2026-12-20T08:59:04.628Z"
  },
  "content": "The service is read-only on Sunday from 02:00 to 05:00 UTC.",
  "destinationURL": "https://status.example.com",
  "publishDate": "2026-12-20T09:00:00.000Z",
  "isPrivate": false,
  "createdAt": "2026-12-20T08:59:07.089Z",
  "updatedAt": "2026-12-20T08:59:12.536Z"
}
```

When the alert is deleted, or the client can no longer read it, `realtime` also sends the event `alerts:delete`:

```json
{ "id": "6b2798db399afb85f51b78f6" }
```

|                  | WSS service (0.x)                                                       | `realtime` (2.0)                                                          |
| ---------------- | ----------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| Document ID      | `_id`                                                                   | `id`                                                                      |
| Localized fields | an object with every locale (`{ "en": "..." }`)                         | the value in the client's locale (`auth.locale`, else the default locale) |
| Relationships    | `alertType` and `thumb` replaced by the stored documents (`_id`, `__v`) | as the REST API populates them (depth 1)                                  |
| Internal keys    | `__v`                                                                   | none                                                                      |
| Receivers        | every connected client                                                  | clients that subscribed to `alerts`, through the REST API's access rules  |
| Deletes          | not sent                                                                | `alerts:delete` with `{ "id" }`                                           |
| Connection       | no credential                                                           | optional `auth.token`; anonymous clients get what anonymous requests see  |

Moving a client: connect to the `realtime` host, call `emitWithAck("subscribe", ["alerts"])` (or set `REALTIME_DEFAULT_COLLECTIONS=alerts` for clients that can't be changed yet), read `id` instead of `_id`, read localized fields as plain values, and handle `alerts:delete`.

## Upgrading from 0.x

This section applies to 1.x too: apps 1.0.0 is 0.31.1 renumbered (see [Versions and support](#versions-and-support)).

At its first start, Mzinga apps 2.0 runs the migrations that 0.x left to scripts (M2-1), so a tenant can upgrade from any 0.x release. Each runs once, on one instance, is logged (`[MIGRATIONS]`) and recorded in the `apps-migrations` collection; a migration that fails is retried at the next start.

| Migration                                | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ---------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Roles from the environment               | Copies the 0.x role lists into the `roles` collection: creates the roles named in `PAYLOAD_PUBLIC_ADDITIONAL_ROLES`, `PAYLOAD_PUBLIC_ADMIN_PANEL_ROLES`, `PAYLOAD_PUBLIC_CONTENT_WRITE_ROLES` and `PAYLOAD_PUBLIC_API_KEY_SELF_SERVICE_ROLES`, and gives each custom role the capability of the list it was in. Built-in roles keep their capabilities: a list that left one out (for example `PAYLOAD_PUBLIC_ADMIN_PANEL_ROLES=admin`, without `editor`) is logged as a warning, because that can't be expressed any more. After the upgrade the variables are no longer read; remove them. |
| `admin-webhooks` → `event-subscriptions` | Each group of rows (same target, envelope version and field) becomes an event subscription with the row's envelope version; migrated rows are disabled in the stored documents. A group the event subscription rules reject (for example an `http://` URL with `HOOKS_REQUIRE_HTTPS`) is logged as a warning and its rows stay enabled: fix the target or the rules, then run `node dist/scripts/migrateWebhooks.js --apply` in the API container (with `MZINGA_CONFIG_PATH=dist/mzinga.config.js`), or `npm run webhooks:migrate -- --apply` from a checkout.                               |
| User API keys → API clients              | Every user with an enabled key gets an API client `user:<email>` with the same roles and the same key. Integrations switch to `Authorization: api-clients API-Key <same key>`. The users keep their key, which works again only with `MZINGA_PUBLIC_USER_API_KEYS_ENABLED=true`.                                                                                                                                                                                                                                                                                                             |
| `admin-operations` → audit log           | Copies the restart records into the audit log.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |

The old collections' documents stay in MongoDB; delete them once the upgrade is confirmed.

**Custom entity definitions written for 0.x:** `allowCreate` at the top level of a relationship or upload field, which 0.x accepted, is read as `admin.allowCreate` (where core 2.0 expects it; an `admin.allowCreate` already set wins). Without this, core 2.0 rejects the definition and the custom entity isn't loaded. The stored definition isn't changed; move the option under `admin` when you next edit it.

### Several instances starting together

Backoffice, API and real-time pods may start at the same time (a rollout, or several replicas). The migrations stay safe:

- **One instance runs each migration; the others wait for it.** An instance claims a migration in `apps-migrations` (`legacy:<name>`) and renews the claim every 15 seconds while it runs. The others wait, logging `is running on another instance (<owner>): waiting for it`, and continue when it's done. If it fails, they continue without it and the next start retries it.
- **A claim that is no longer renewed is taken over after 2 minutes**, so a pod killed in the middle of a migration doesn't block the others for long. The record's `owner` (`host:pid:random`) says which instance holds it.
- **Pods aren't ready until their start is complete.** `/probes/startup` and the liveness probes answer as soon as the process listens, so Kubernetes doesn't restart a pod that is waiting; `/probes/ready` answers `503` until the migrations and the rest of the start are done, so no traffic reaches a pod that would still see the 0.x data.
- **The custom entity definition files** (`<tenant>/custom-entities/definitions`) are imported by one instance at a time (lock `lock:custom-entity-files`), after the roles migration, so a definition that grants a role created from the environment is imported at the first start and is never imported twice.

The migrations can also run before the new pods start, as a one-off job. The Helm chart does this in a pre-upgrade job (`migrations.job`); elsewhere, run in the API image:

```bash
node dist/scripts/runStartupMigrations.js      # MZINGA_CONFIG_PATH=dist/mzinga.config.js is set in the image
npm run migrations:run                         # from a checkout
```

It uses the API's environment (database, roles variables), exits `0` when every migration is done (here or before) and `1` when one failed. Running it again, or running it while pods start, is safe.

## Webhook Notifications in Mzinga

In the Mzinga domain, the term **webhook notification** refers to both traditional HTTP webhooks (HTTP POST requests to external URLs) and events published to RabbitMQ. This is a broader definition than in most software projects, where "webhook" typically means only HTTP callbacks. In Mzinga, both mechanisms are configured and triggered in the same way, allowing you to integrate with external systems using either HTTP or RabbitMQ.

You can configure webhook notifications in two ways. Both can be used at the same time.

### Option 1: Event subscriptions (no restart)

Create them in **Admin > Event Subscriptions** or with the management API (see [Event subscriptions](#event-subscriptions)): a collection (custom entities are listed too), optionally a field, the events, and an HTTP or RabbitMQ target.

Changes apply to every running instance (backoffice and API) without a restart:

- With MongoDB as a replica set, instances follow a change stream on the `event-subscriptions` collection and apply changes within about a second.
- Each instance also checks for changes every `WEBHOOKS_SYNC_INTERVAL_MS` milliseconds (default `30000`; `0` disables the check). This is the fallback when change streams are not available.

The **Admin Webhooks** collection (`admin-webhooks`) was removed in Mzinga apps 2.0: its rows become event subscriptions at the first start (see [Upgrading from 0.x](#upgrading-from-0x)).

### Option 2: With environment variables (restart needed)

1. **Set an environment variable using the following format:**

   ```bash
   HOOKSURL_<COLLECTION_SLUG>_<HOOK_TYPE>=<TARGETS>
   HOOKSURL_<COLLECTION_SLUG>_FIELD_<FIELD_NAME>_<HOOK_TYPE>=<TARGETS>
   ```

   - `<COLLECTION_SLUG>`: the collection slug in upper case, exactly as the slug is written (e.g. `STORIES`, `SCHEDULED-TASKS`).
   - `<FIELD_NAME>`: a top-level field name in upper case (e.g. `LASTEXECUTION`).
   - `<HOOK_TYPE>`: the event type (e.g. `AFTERCHANGE`, `BEFORECHANGE`).
   - `<TARGETS>`: a comma-separated list of HTTP endpoints and/or `rabbitmq` (any letter case).

   **Example for RabbitMQ:**

   ```bash
   HOOKSURL_SCHEDULED-TASKS_FIELD_LASTEXECUTION_AFTERCHANGE=rabbitmq
   ```

   **Example for HTTP webhook:**

   ```bash
   HOOKSURL_STORIES_FIELD_TITLE_AFTERCHANGE=https://your-webhook-endpoint.com/notify
   ```

2. **If using RabbitMQ, set the `RABBITMQ_URL` variable.** Without it, `rabbitmq` targets are skipped.

   ```bash
   RABBITMQ_URL=amqp://guest:guest@localhost:5672/
   ```

3. **Restart your app** after changing environment variables.

Environment variable subscriptions and UI subscriptions are combined. When both point to the same target for the same event, the notification is sent only once.

### How It Works

- When the specified event occurs (e.g., the `lastExecution` field is updated), Mzinga sends a notification to the configured HTTP endpoint or publishes an event to RabbitMQ.
- The payload includes details about the event, such as the data, document, operation type, and more.
- RabbitMQ events are published to the `mzinga_events` topic exchange, with the `HOOKSURL_...` key as routing key. They are also routed to the durable `mzinga_events_durable` exchange.
- Events go through the outbox by default, so Mzinga sends them again when RabbitMQ or an endpoint doesn't answer. See [Guaranteed delivery](#guaranteed-delivery-outbox).
- With `HOOKS_V1_VIA_OUTBOX=false`, v1 notifications are sent once: when the target can't be reached, the event is skipped and logged, and the write still succeeds.

### Envelope v2 (default)

Since Mzinga apps 2.0, `HOOKSURL_*` subscriptions and new subscriptions use **v2**. Subscriptions created before keep the version they have (v1 unless changed), and v1 messages don't change: same exchange, routing key, body and properties.

v2 sends a [CloudEvents 1.0](https://cloudevents.io/) event in structured mode, with the v1 payload unchanged under `data`:

```json
{
  "specversion": "1.0",
  "id": "01JF3Q8M2X7Y5K9T4R6W0ZB1CD",
  "source": "mzinga/<TENANT>/<ENV>",
  "type": "HOOKSURL_STORIES_AFTERCHANGE",
  "subject": "stories/<document id>",
  "time": "2026-12-14T10:00:00.000Z",
  "datacontenttype": "application/json",
  "tenant": "<TENANT>",
  "origin": "user:<id>",
  "hops": 0,
  "correlationid": "<correlation id>",
  "locale": "it",
  "schemaversion": "2",
  "data": {
    "hook": {
      "envKey": "HOOKSURL_STORIES_AFTERCHANGE",
      "key": "stories",
      "type": "afterChange"
    },
    "doc": {},
    "previousDoc": {},
    "operation": "update"
  }
}
```

- **Staying on v1:** set **Envelope version** to v1 on a subscription (or `envelopeVersion: 1` in the management API), or set `HOOKS_ENVELOPE_VERSION=1` to keep all `HOOKSURL_*` subscriptions on v1. A v1 and a v2 subscription for the same event both deliver, so consumers can move one at a time. After upgrading to 2.0, check for a `HOOKSURL_*` variable and a stored subscription with the same target: the variable is now v2 and the stored one keeps v1, so the target receives both formats.
- **RabbitMQ:** v2 events go to the durable topic exchange `mzinga_events_v2` (same routing keys), never to `mzinga_events`, so v1 consumers never receive them. Properties: `contentType: application/cloudevents+json`, `messageId` (the event `id`), `correlationId`, `type`, `timestamp`, and the headers `mzinga-tenant`, `mzinga-origin` and `mzinga-hops`. The exchange is declared on the first v2 event.
- **HTTP:** the envelope is POSTed with `Content-Type: application/cloudevents+json`.
- **`id`** is a ULID, the same for every v2 delivery of one event: use it to drop duplicates.
- **`origin`** says who caused the write: `user:<id>`, `apikey:<id>` (user API key), `apiclient:<name>`, `integration:<name>` (API client with the `integration` role), `anonymous`, or `system` (Local API). Only an `integration` API client can add to it, with the `X-Mzinga-Origin` header (`integration:<name>:<header>`).
- **`hops` and loops:** a consumer that writes back to Mzinga because of an event sends `X-Mzinga-Hops: <hops + 1>` (and `X-Correlation-Id: <correlationid>`). When a write arrives with `hops` at or above `HOOKS_MAX_HOPS` (default `5`), its v2 events are skipped and a warning is logged. v1 events are always sent.
- **`correlationid`** comes from `X-Correlation-Id`, otherwise from the OpenTelemetry trace, otherwise it is the event `id`.
- **`locale`** (since 2.5) is the language that was saved, or `all` when the change has every language or deletes the document. It is absent when the language isn't known.

### Message samples: an alert, v1 and v2

An editor changes the `content` of an alert (`PATCH /api/alerts/<id>`). These are the messages that the `alerts` / `afterChange` subscriptions deliver, captured from Mzinga apps 2.0 (tenant `example`, `ENV=staging`).

**The v1 payload.** v1 HTTP posts it as the body; v1 RabbitMQ wraps it in `{ "type", "data" }`; v2 carries it unchanged under `data`.

```json
{
  "hook": {
    "envKey": "HOOKSURL_ALERTS_AFTERCHANGE",
    "key": "alerts",
    "type": "afterChange"
  },
  "doc": {
    "id": "6b2798db399afb85f51b78f6",
    "title": "Planned maintenance",
    "alertType": {
      "id": "6b2798d8399afb85f51b78f5",
      "type": "maintenance",
      "iconURL": "https://cdn.example.com/icons/maintenance.svg",
      "createdAt": "2026-12-20T08:59:04.628Z",
      "updatedAt": "2026-12-20T08:59:04.628Z"
    },
    "content": "The service is read-only on Sunday from 02:00 to 05:00 UTC.",
    "destinationURL": "https://status.example.com",
    "publishDate": "2026-12-20T09:00:00.000Z",
    "isPrivate": false,
    "createdAt": "2026-12-20T08:59:07.089Z",
    "updatedAt": "2026-12-20T08:59:12.536Z"
  },
  "previousDoc": {
    "id": "6b2798db399afb85f51b78f6",
    "title": "Planned maintenance",
    "alertType": "6b2798d8399afb85f51b78f5",
    "content": "The service is read-only on Sunday from 02:00 to 04:00 UTC.",
    "destinationURL": "https://status.example.com",
    "publishDate": "2026-12-20T09:00:00.000Z",
    "isPrivate": false,
    "createdAt": "2026-12-20T08:59:07.089Z",
    "updatedAt": "2026-12-20T08:59:07.089Z"
  },
  "operation": "update"
}
```

- `doc` is the document after the change, with relationships populated (`alertType`); `previousDoc` is the stored version before it, with IDs only.
- `operation` is `create` or `update`; on `create`, `previousDoc` is `{}`. Keys without a value (`data`, `originalDoc`, `findMany`) are left out.

**v1 over HTTP:** `POST <url>` with `Content-Type: application/json` and the v1 payload as body. No event ID, no signature.

**v1 over RabbitMQ:** exchange `mzinga_events` (also routed to `mzinga_events_durable`), routing key `HOOKSURL_ALERTS_AFTERCHANGE`, `contentType: application/json`, and this body:

```jsonc
{
  "type": "HOOKSURL_ALERTS_AFTERCHANGE",
  "data": { "hook": { ... }, "doc": { ... }, "previousDoc": { ... }, "operation": "update" }
}
```

**v2 over HTTP:** the CloudEvents envelope, with the Standard Webhooks headers when the subscription signs its deliveries:

```http
POST <url>
Content-Type: application/cloudevents+json
webhook-id: 01MA9ATB93XTB5CGCAD4K9WB0J
webhook-timestamp: 1797757152
webhook-signature: v1,zNdvKp1typdK6VrLNlRD8pK1hvZvzv3+mENEgt8w6UE=
```

```jsonc
{
  "specversion": "1.0",
  "id": "01MA9ATB93XTB5CGCAD4K9WB0J",
  "source": "mzinga/example/staging",
  "type": "HOOKSURL_ALERTS_AFTERCHANGE",
  "subject": "alerts/6b2798db399afb85f51b78f6",
  "time": "2026-12-20T08:59:12.547Z",
  "datacontenttype": "application/json",
  "tenant": "example",
  "origin": "user:6b262fe84195ea5bc00b3253",
  "hops": 0,
  "correlationid": "01MA9ATB93XTB5CGCAD4K9WB0J",
  "schemaversion": "2",
  "data": { "hook": { ... }, "doc": { ... }, "previousDoc": { ... }, "operation": "update" }
}
```

**v2 over RabbitMQ:** the same envelope as body, on exchange `mzinga_events_v2`, with these properties:

```json
{
  "exchange": "mzinga_events_v2",
  "routingKey": "HOOKSURL_ALERTS_AFTERCHANGE",
  "properties": {
    "contentType": "application/cloudevents+json",
    "messageId": "01MA9ATB93XTB5CGCAD4K9WB0J",
    "correlationId": "01MA9ATB93XTB5CGCAD4K9WB0J",
    "type": "HOOKSURL_ALERTS_AFTERCHANGE",
    "timestamp": 1797757152,
    "headers": {
      "mzinga-hops": 0,
      "mzinga-origin": "user:6b262fe84195ea5bc00b3253",
      "mzinga-tenant": "example"
    }
  }
}
```

`id`, `webhook-id` and `messageId` are the same ULID for every v2 delivery of the event. Without an `X-Correlation-Id` on the request, `correlationid` is the event `id`.

|                         | v1                                            | v2                                                               |
| ----------------------- | --------------------------------------------- | ---------------------------------------------------------------- |
| HTTP body               | the payload                                   | the envelope, payload under `data`                               |
| RabbitMQ body           | `{ "type", "data": payload }`                 | the envelope, payload under `data`                               |
| RabbitMQ exchange       | `mzinga_events` (and `mzinga_events_durable`) | `mzinga_events_v2`                                               |
| Content type            | `application/json`                            | `application/cloudevents+json`                                   |
| Event ID for duplicates | none                                          | `id` (`messageId`, `webhook-id`)                                 |
| Signature               | none                                          | `webhook-signature`, when signing is on                          |
| Context                 | none                                          | `source`, `subject`, `tenant`, `origin`, `hops`, `correlationid` |

A RabbitMQ consumer reads the payload at `body.data` in both versions. An HTTP receiver moving to v2 reads `body.data` instead of `body`, and should drop duplicates by `id`.

### Guaranteed delivery (outbox)

v2 events are delivered at least once through a transactional outbox:

1. The hook writes one record per event to the MongoDB collection `mzinga_outbox`, **in the same transaction as the change**. If the change rolls back, the event is gone too; an event is never sent for a change that didn't happen. Inside a transaction, a failed outbox write fails the change.
2. A relay sends each destination after the commit and retries failures with exponential backoff. RabbitMQ deliveries use publisher confirms. Once the maximum attempts are used up, the destination is marked `dead` and kept for inspection. Delivered records are removed after `OUTBOX_RETENTION_DAYS`.
3. A destination may receive an event more than once (after a crash or a timeout): drop duplicates by the event `id`.

Transactions need a MongoDB replica set (as in production). On a standalone MongoDB, a warning is logged at startup and records are written without a transaction.

v1 deliveries go through the outbox too since Mzinga apps 2.0: same message and request, now retried, so a consumer may see a duplicate. `HOOKS_V1_VIA_OUTBOX=false` keeps the 0.x direct path: sent from the hook, once, with no retry.

The relay runs in every API and backoffice process; several relays share the work safely through leases. Settings:

| Variable                                       | Default           | Meaning                                                                             |
| ---------------------------------------------- | ----------------- | ----------------------------------------------------------------------------------- |
| `OUTBOX_RELAY_ENABLED`                         | `true`            | Run the relay in this process. Set `false` on pods that should only write.          |
| `OUTBOX_RELAY_CONCURRENCY`                     | `4`               | Records sent in parallel by one relay (max `32`).                                   |
| `OUTBOX_MAX_ATTEMPTS`                          | `12`              | Attempts per destination before it is marked `dead`.                                |
| `OUTBOX_RETRY_BASE_MS` / `OUTBOX_RETRY_MAX_MS` | `1000` / `300000` | First retry delay, doubled at each attempt up to the maximum (±20 % jitter).        |
| `OUTBOX_HTTP_TIMEOUT_MS`                       | `10000`           | Timeout of one HTTP delivery.                                                       |
| `OUTBOX_LEASE_MS`                              | `60000`           | How long a relay holds a record; a crashed relay's records are taken over after it. |
| `OUTBOX_POLL_MS`                               | `1000`            | Poll interval; a change stream wakes the relay earlier on a replica set.            |
| `OUTBOX_RETENTION_DAYS`                        | `7`               | How long delivered records are kept.                                                |
| `HOOKS_V1_VIA_OUTBOX`                          | `true`            | Send v1 deliveries through the outbox. `false` keeps the 0.x direct path.           |

### Metrics

Every process serves Prometheus metrics at `/metrics`: HTTP requests by path, method and status code, and the Node.js process.

Set `METRICS_PORT` (the Helm chart uses `8888`) to serve them on a port of their own. `/metrics` is then no longer on `PORT`, so it can stay inside the cluster, and it adds the state of the [outbox](#guaranteed-delivery-outbox):

| Metric                                     | Meaning                                                                                     |
| ------------------------------------------ | ------------------------------------------------------------------------------------------- |
| `mzinga_outbox_pending_events`             | Events that wait for delivery, retries included                                             |
| `mzinga_outbox_dead_events`                | Events with a destination that gave up after `OUTBOX_MAX_ATTEMPTS`, until they are replayed |
| `mzinga_outbox_oldest_pending_age_seconds` | Age of the oldest event that waits, `0` when none does                                      |

The instances of a tenant share one outbox and report the same values: aggregate them with `max`, not `sum`. The values are read from the database at most every 10 seconds, and left out when it can't be read. With the default retry settings an event is delivered or dead after about 25 minutes, so an older pending event usually means that no relay is running. The Helm chart has optional alerts on both.

### Event subscriptions

**Admin > Event subscriptions** (collection `event-subscriptions`) holds one document per subscription, and is the way forward for backoffice webhooks:

- `key`: stable, unique identifier (lower-case letters, digits, dashes), generated when empty.
- `collectionSlug` (any collection, custom entities and plugins included), optional top-level `field` for field hooks, and one or more `events`.
- Target `http` (with `url`) or `rabbitmq`, `envelopeVersion` (`2` by default; `1` keeps the 0.x message), `enabled`.
- `managedBy`: set for subscriptions owned by a pipeline; they can only be changed there.

Each subscription delivers on its own: it is never merged with an env subscription to the same target.

**Moving from Admin > WebHooks (0.x):** Mzinga apps 2.0 does it at the first start. `npm run webhooks:migrate` shows what it does (dry run): rows with the same target, version and field become one subscription, which keeps the row's envelope version (v1 unless set), and the migrated rows are disabled in the stored `admin-webhooks` documents.

**HTTP target policy** (optional, per tenant): `HOOKS_ALLOWED_URL_PATTERNS` (comma-separated hosts or `*.domain` patterns) limits where event subscriptions can send; `HOOKS_REQUIRE_HTTPS=true` rejects `http://` URLs except for allowed hosts. Unset means no restriction.

**Management API** (`/api/management/v1`, admins only: admin users, or API clients with the `admin` role, `Authorization: api-clients API-Key <key>`). The OpenAPI document is at `GET /api/management/v1/openapi.json`.

| Method and path                                                                          | Purpose                                                                                            |
| ---------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `GET /event-subscriptions?collection=&event=&enabled=&source=api\|env\|all&limit=&page=` | List; `env`/`all` add the `HOOKSURL_*` subscriptions, read-only, without credentials               |
| `POST /event-subscriptions`                                                              | Create                                                                                             |
| `PUT /event-subscriptions/by-key/:key`                                                   | Create or replace by key (idempotent, for Terraform and GitOps); omitted fields get their defaults |
| `GET`, `PATCH`, `DELETE /event-subscriptions/:id`                                        | Read, update part, delete                                                                          |
| `GET /event-types`                                                                       | Every collection with its hooks and top-level fields                                               |

```json
{
  "key": "orders-to-erp",
  "collection": "orders",
  "events": ["afterChange", "afterDelete"],
  "target": { "type": "http", "url": "https://erp.example.com/mzinga" },
  "envelopeVersion": 2
}
```

Responses carry an `ETag`; `PUT`, `PATCH` and `DELETE` accept `If-Match` and answer `412` when the subscription changed meanwhile. Unknown fields are rejected. Errors have one shape: `{ "errors": [{ "code", "message", "path" }] }`.

**Deliveries** (from the outbox: every delivery, unless `HOOKS_V1_VIA_OUTBOX=false` keeps v1 direct). The subscription's edit page in the backoffice shows the same log, with a button to replay dead deliveries.

| Method and path                                                                | Purpose                                                                                                                  |
| ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------ |
| `GET /event-subscriptions/:id/deliveries?status=&since=&until=&limit=&cursor=` | Delivery log of a subscription, newest first: event id, subject, status, attempts, last response code, error and latency |
| `GET /deliveries?status=&collection=&since=&until=&limit=&cursor=`             | Across subscriptions                                                                                                     |
| `GET /deliveries/:eventId`                                                     | One event with all its destinations; `?include=body` adds the stored payload (each read is logged)                       |
| `POST /deliveries/:eventId/replay`                                             | Send the dead destinations again (`?all=true`: every destination), same event id                                         |
| `POST /event-subscriptions/:id/deliveries/replay`                              | Replay a subscription's dead deliveries, optionally `{ "since", "until" }`                                               |
| `GET /deliveries/stats`                                                        | `pending`, `dead`, `oldestPendingAgeSeconds`; for Prometheus, see [Metrics](#metrics)                                    |

Statuses: `pending`, `delivered`, `dead` (gave up after `OUTBOX_MAX_ATTEMPTS`), `cancelled` (the subscription was disabled or deleted before delivery). Pages are cursor-based: pass `nextCursor` as `cursor`.

**Signing** (v2 HTTP deliveries; v1 requests are never signed). With **Sign deliveries** on, every delivery carries [Standard Webhooks](https://github.com/standard-webhooks/standard-webhooks/blob/main/spec/standard-webhooks.md) headers: `webhook-id` (the event id), `webhook-timestamp` (seconds) and `webhook-signature: v1,<base64 HMAC-SHA256 of "<id>.<timestamp>.<body>">`. Receivers can verify them with any Standard Webhooks library, using the secret (`whsec_...`).

- Enabling signing creates a secret; the management API returns it once (`secret` in the response). Secrets are stored encrypted and never shown again.
- `POST /event-subscriptions/:id/rotate-secret` with `{ "graceSeconds": 86400 }` (default 24 h, at most 7 days) returns a new secret; the previous one also signs during the grace period, so `webhook-signature` then carries two signatures. The backoffice has the same action (**Generate new secret**).
- `POST /event-subscriptions/:id/test` sends a `mzinga.test` event to that subscription only, through the outbox; follow its `eventId` in the delivery log. Not available for v1 RabbitMQ subscriptions, whose exchange every v1 consumer reads.
- `MZINGA_SECRETS_KEY` encrypts the secrets: a base64 32-byte key (`openssl rand -base64 32`), or `<id>:<key>,<id>:<key>` to rotate it (the first encrypts, all decrypt). Without it, a key derived from `MZINGA_SECRET` is used; set it explicitly in production.
- `HOOKS_SIGNING_SECRET` signs the v2 HTTP deliveries of `HOOKSURL_*` env subscriptions (one secret for all of them).

### Supported Hook Types

- `BEFOREVALIDATE`, `BEFORECHANGE`, `AFTERCHANGE`, `AFTERREAD` (field-level)
- `BEFOREOPERATION`, `BEFOREVALIDATE`, `BEFORECHANGE`, `AFTERCHANGE`, `BEFOREREAD`, `AFTERREAD`, `BEFOREDELETE`, `AFTERDELETE`, `AFTERERROR`, `BEFORELOGIN`, `AFTERLOGIN`, `AFTERLOGOUT`, `AFTERME`, `AFTERREFRESH`, `AFTERFORGOTPASSWORD` (collection-level)
- `AFTERERROR` needs Mzinga core 1.1.0 or later (every 2.x version has it). It fires for errors returned by the REST API (not GraphQL), and its payload contains the error name and message.
- Read hooks (`BEFOREREAD`, `AFTERREAD`) fire on every read, so use them sparingly.

---

## Scheduled tasks

Each entry in **Admin → Scheduled Tasks** has a cron `schedule` (5 fields, minute precision, default `*/5 * * * *`), a `timezone` (IANA name, default `UTC`) and an `enabled` flag. A loop built into the server checks every minute for due tasks and updates the task's `lastExecution` through the Local API, so the usual hooks fire: subscribe to that change with `HOOKSURL_SCHEDULED-TASKS_FIELD_LASTEXECUTION_AFTERCHANGE` (RabbitMQ or HTTP) or an event subscription, and act on the task name.

- `lastExecution` is the scheduled slot time (e.g. `10:05:00.000Z`), not the moment the update ran, so `id` + `lastExecution` identifies a run.
- `nextRunAt` (read-only) shows the next slot. It's recomputed when the schedule, the time zone or `enabled` changes.
- Any number of pods can run the loop: each slot fires once (the pod that moves `nextRunAt` first fires it).
- Slots missed while no pod was running fire once, then the task jumps to the next future slot; no backfill. Delivery is at most once: a slot whose update fails isn't retried.
- Entries created before Mzinga 2.0 behave as `*/5 * * * *` in UTC; their first slot is scheduled without firing.

| Variable                | Default | Description                                                                                                                  |
| ----------------------- | ------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `SCHEDULER_ENABLED`     | `true`  | Set to `false` to turn the loop off in this process (for example in API pods when a dedicated scheduler Deployment runs it). |
| `SCHEDULER_INTERVAL_MS` | `60000` | How often the loop looks for due tasks (at least 1000).                                                                      |

The Helm chart's `time-based-executions` CronJob, which touched every task every 5 minutes with an API key, isn't needed any more: running both fires each task twice.

## Pipelines

> Off by default: `kestra.enabled` in the Helm chart installs Kestra and sets `KESTRA_ENABLED=true` and the [other settings](#how-pipelines-run) on api and backoffice. Mzinga then adds the **Pipelines** collection (`/api/pipelines`). Without it, nothing changes.

A pipeline says what starts a run, how the data is transformed and where the result goes. [Kestra](https://kestra.io) runs it; users only work in Mzinga.

| Part           | Choices                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `trigger`      | `event` (records created, updated or deleted in a collection), `schedule` (cron), `amqp` (queue), `kafka` (topic). Events can be limited to some `languages`. Optional `condition`: a JSONata expression that must be true                                                                                                                                                                                                                                                 |
| `steps`        | Up to 20, one after the other: `jsonata` (a [JSONata](https://docs.jsonata.org) transformation), `http` (calls an API and passes the answer on), `connector` (a [work tool](#work-tools)), `ai` (asks an [AI model](#ai-steps)), `file` (works with [files](#files-in-pipelines)), `storage` (files in the [storage of a cloud](#cloud-storage)), `lake` (SQL in a [data lake](#data-lakes)) or `forEach` (runs steps [for each item of a list](#for-each-item-of-a-list)) |
| `publications` | Up to ten, or none when a step calls an API, saves a file, changes one in a cloud or changes a data lake: `mzinga` ([a collection](#writing-to-mzinga)), `http`, `amqp`, `kafka`, `email`                                                                                                                                                                                                                                                                                  |
| `onError`      | Email addresses to notify                                                                                                                                                                                                                                                                                                                                                                                                                                                  |

```json
{
  "name": "Active contacts to the CRM",
  "enabled": true,
  "trigger": {
    "type": "event",
    "collectionSlug": "contacts",
    "operations": ["create", "update"],
    "condition": "data.doc.active = true"
  },
  "steps": [
    {
      "blockType": "jsonata",
      "name": "Read the event",
      "expression": "{ \"code\": data.doc.id, \"vat\": data.doc.vatNumber }"
    },
    {
      "blockType": "http",
      "name": "Look up the company",
      "url": "https://registry.example.com/companies",
      "method": "GET",
      "credential": "registry",
      "request": "{ \"path\": \"/\" & vat }",
      "acceptStatuses": [404]
    },
    {
      "blockType": "jsonata",
      "name": "Combine",
      "expression": "{ \"code\": input.code, \"company\": response.status = 404 ? null : response.body.name }"
    }
  ],
  "publications": [
    {
      "blockType": "http",
      "url": "https://crm.example.com/contacts",
      "method": "PUT",
      "credential": "crm",
      "request": "{ \"path\": \"/\" & code, \"body\": $ }"
    }
  ]
}
```

- **Variable requests:** `request` is JSONata that returns any of `path` (added to `url`), `query`, `headers` and `body`. Without it, the body is the result of the step before. The server is the one in `url`. Instead of `path`, the expression can return `url`: a full address from an earlier answer, such as the next page. It must be on the same server, or on one of the credential's servers. Characters that a URL can't have stop the run: use `$encodeUrlComponent(code)` in the path. In the same way, `message` sets `routingKey` and `body` (AMQP), `key` and `body` (Kafka) or `subject` and `body` (email).
- **API call in a step:** the next step gets `{ "input": …, "response": { "status": …, "headers": …, "body": … } }`, so it can combine the answer with the data from before. Header names are in lower case. Statuses in `acceptStatuses` (400 to 499) don't stop the run.
- **Webhooks:** to start a pipeline when another system calls, let its webhook create records of a custom entity, see [Receiving webhooks](#receiving-webhooks-from-other-systems), and use an `event` trigger on that entity.
- **Only when:** steps and publications take a `condition`, JSONata that must be true. A step that doesn't run hands on what it got. [Create or update](#create-or-update) shows how to use it.
- **Content type:** `contentType` of a request is `application/json` by default. JSON Patch, merge patch, forms (the body is an object), plain text and XML (the body is a text) are possible too, and so are [files](#files-in-pipelines).
- **Email:** `format` is `text` or `html`. HTML is sent as it is: tags in the data come through too. `attachments` is JSONata that returns [files](#files-in-pipelines).
- **Token from one API for the next:** a step can send what the step before received, also as `Authorization`: `{ "headers": { "Authorization": "Bearer " & response.body.token } }`, or `response.headers."x-auth-token"` when the token is in a header. A token used this way can be read in the data of the run.
- **All pages:** a step can read a list that comes in pages, see [below](#all-pages-of-a-list).
- **Lists:** `forEach` runs its own steps for each item, see [below](#for-each-item-of-a-list).
- **Who:** `admin` and `pipelines-admin` work with every pipeline. A custom role with **Can define pipelines** sees, changes and deletes only the ones its users own. The owner is who created the pipeline; only `admin` and `pipelines-admin` can change it.
- **Collections:** only `admin` can use administration collections (such as users, roles, API clients, the audit log or communications) in a pipeline, and only `admin` can then change that pipeline or restore a version that uses one. `pipelines-admin` can still delete it. Every other collection is open to anyone who can define pipelines, so give the capability with that in mind.
- **Credentials** are referenced by name, see [below](#pipeline-credentials). Passwords and keys don't belong in a pipeline: URLs with a password and fixed headers such as `Authorization` are refused.
- **No Kestra expressions:** `{{`, `{%` and `{#` are refused in every text, and spaces, tabs and line breaks in every URL.
- **Time limit:** a transformation or condition may take one minute.
- **Languages:** with `languages`, an event starts the pipeline only when one of these languages was saved. A change of every language, and deleting a record, always count. The event has the language in `locale`.
- **Loops:** a pipeline isn't started by its own changes, only by those of others, unless `ownChanges` is true. Mzinga recognises them by the API client of the pipelines, or by another one with the `integration` role in an API call. Requests of a pipeline that starts on an event also carry `X-Mzinga-Hops` and `X-Correlation-Id`: when pipelines start each other, or `ownChanges` is on, the loop stops at `HOOKS_MAX_HOPS`. A loop through RabbitMQ or Kafka isn't noticed: don't let a pipeline publish to what starts it.
- **Versions:** the last 50 are kept. Restoring one brings back the definition; the owner and `enabled` stay as they are.

### Writing to Mzinga

The target `mzinga` writes the result, one record or a list, to a collection:

| Setting    | Choices                                                                                                                                                                                                           |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `findBy`   | `externalId` (default): changes the record with this [external ID](#bulk-upsert-by-external-id), or creates it. `id`: changes the document with this Mzinga ID, in any collection, and never creates one          |
| `language` | The language to write, e.g. `it`. Empty: the default language                                                                                                                                                     |
| `saveAs`   | Only with `findBy: "id"`, in collections with drafts. `keep` (default): a published document stays published, and one with a draft gets a newer draft. `draft`: always a draft. `publish`: publishes the document |

```json
{
  "blockType": "mzinga",
  "collectionSlug": "stories",
  "findBy": "id",
  "language": "it",
  "saveAs": "draft"
}
```

- **Only the fields in the result change.** Other fields and other languages stay.
- **Publishing** publishes only the language that is written, in stories and in collections with [`publishByLanguage`](#publishing-each-language-on-its-own). In other collections a draft has all languages: who publishes the document later, for example after a change in English, publishes the Italian draft with it.
- **A published document must be complete** in the language that is written: when a required field is empty there, the run fails and names the field. Send all required fields, or save as a draft.
- Through the API: `POST /api/<collection>/change?locale=it` with `{ "docs": [{ "id": "…", … }], "saveAs": "keep" }`, while pipelines are on. Up to 500 documents, a result for each, and safe to repeat with an `Idempotency-Key`, as for the [upsert](#bulk-upsert-by-external-id).

### Work tools

The step and the target **Work tool** hold ready-made operations. Choose the system and the operation, name a credential and fill in the fields; each value is a fixed text or JSONata.

| System                | Operations                                                                                          | Credential                                                                             |
| --------------------- | --------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| Jira Cloud            | Find (JQL), read, create and change issues; comments; transitions                                   | `basic`: email address and API token                                                   |
| Azure DevOps Services | Find (WIQL), read, create and change work items; comments; pull requests, their comments and status | `basic` with a personal access token as the password, or `oauth2` with Microsoft Entra |
| GitLab                | Issues, merge requests and their comments                                                           | `bearer`: access token                                                                 |
| GitHub                | Issues, search, comments, pull requests, reviews                                                    | `bearer`: fine-grained token                                                           |
| Slack                 | Send messages; read channels, messages and threads                                                  | `bearer`: bot token                                                                    |
| Microsoft Teams: read | Channels, messages, replies, through Microsoft Graph                                                | `oauth2` with Microsoft Entra                                                          |
| Microsoft Teams: send | A message to one channel, through a workflow of that channel                                        | `api-key`, sent as the query parameter `sig`                                           |

```json
{
  "blockType": "connector",
  "name": "Create issue",
  "system": "jira",
  "operation": "createIssue",
  "url": "https://example.atlassian.net",
  "credential": "jira-main",
  "values": {
    "project": "ABC",
    "type": "Task",
    "summary": { "jsonata": "data.doc.title" }
  }
}
```

Business systems work in the same way, from Mzinga 2.5:

| System                                        | Operations                                                                                                     | Credential                                                            |
| --------------------------------------------- | -------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| Salesforce (`salesforce`)                     | Find (SOQL), read, create, change and delete records of any object; create or change by external ID            | `oauth2` with the client credentials flow, on your My Domain address  |
| HubSpot (`hubspot`)                           | Find, read, create, change and delete companies, contacts, deals, tickets and custom records; link two records | `bearer`: a service key, or the token of a private app                |
| Dynamics 365, Dataverse (`dynamics`)          | Find (OData), read, create, change and delete rows of any table; create or change by alternate key             | `oauth2` with Microsoft Entra; scope `https://<environment>/.default` |
| ServiceNow (`serviceNow`)                     | Find (encoded query), read, create, change and delete records of any table; incidents; comments and work notes | `oauth2` with the client credentials grant, or `basic`                |
| Jira Service Management Cloud (`jiraService`) | Service desks, request types and their fields; find, read and create requests; comments; status; approvals     | `basic`: email address and API token                                  |

- **The next step** gets the same as after an API call: `{ input, response: { status, headers, body } }`. Lists are read with all their pages, and `body` is then the list.
- **The same rules** as for an API call apply: allowed servers, repeats, and secrets only in credentials. Data in an address stays inside its part of the path.
- **Teams:** Microsoft lets only a signed-in person send through Graph, so a pipeline sends to a workflow with the trigger "When a Teams webhook request is received". Its address holds a secret: leave out `&sig=…` and put the value in the credential.
- **Azure DevOps:** "Find work items" returns IDs only, and "Read work items" takes at most 200 of them. The comments use a preview version of Microsoft's API.
- **Safe to repeat:** prefer "Create or change … by external ID" (Salesforce) or "by key" (Dynamics 365) to "Create": a run that is started again then doesn't make a second record.
- **Texts in a search:** a value from your data becomes part of the search. Escape its quotes, `$replace($replace(name, "\\", "\\\\"), "'", "\\'")` for Salesforce and `$replace(name, "'", "''")` for Dynamics 365, or somebody else's text can change what is found.
- **ServiceNow** can ignore a condition with a wrong field name, and then returns more records. Try a search before you use its result to change something.
- **HubSpot** gives at most 10,000 records for one search.
- **Something missing?** Use an API call. New operations are descriptions in `src/pipelines/connectors`.

### Files in pipelines

The step **File** does one thing with a file. `task` says what:

| `task`         | What                                                                                                       | The next step gets |
| -------------- | ---------------------------------------------------------------------------------------------------------- | ------------------ |
| `load`         | Takes the file of a Mzinga document: the one of the event, or the ID in `document`                         | `file`, `document` |
| `create`       | Makes a file from the data. `createFormat`: `csv`, `xlsx`, `json`, `xml`, `parquet`, `txt`, `md` or `html` | `file`             |
| `read`         | Reads the content. `readFormat`: `csv`, `xlsx`, `json`, `xml`, `parquet`, `text` or `base64`               | `content`          |
| `save`         | Saves the file as a new document of `collectionSlug`, or as the new file of the one in `document`          | `saved`            |
| `markdown`     | Turns Markdown into HTML, for example the answer of an AI step for an email                                | `html`             |
| `zip`, `unzip` | Puts files in a zip file, takes them out of one                                                            | `file`; `files`    |

The next step always gets `input` too: what this step got.

```json
{
  "trigger": {
    "type": "schedule",
    "schedule": "0 7 * * 1",
    "timezone": "Europe/Rome"
  },
  "steps": [
    {
      "blockType": "http",
      "name": "Read the orders",
      "url": "https://shop.example.com/orders",
      "method": "GET",
      "credential": "shop"
    },
    {
      "blockType": "file",
      "name": "Make the table",
      "task": "create",
      "createFormat": "xlsx",
      "content": "response.body.items",
      "fileName": "\"orders-\" & $substring($now(), 0, 10)"
    },
    {
      "blockType": "file",
      "name": "Keep it",
      "task": "save",
      "collectionSlug": "files",
      "data": "{ \"title\": file.name, \"isPrivate\": true }"
    }
  ],
  "publications": [
    {
      "blockType": "email",
      "credential": "mail",
      "to": ["sales@example.com"],
      "subject": "Orders of the week",
      "attachments": "input.file"
    }
  ]
}
```

- **A file** is `{ "uri", "name", "type", "size" }`: a pointer. The content stays in Kestra's storage and is deleted with the run. A pipeline can use only its own files.
- **Which file:** `file` of the step before, or the JSONata in `file`, such as `input.file`. `zip` takes a list from `files`.
- **Tables** (CSV, Excel, Parquet, XML) are made from a list of objects: each one is a row, and columns can differ between them. When a table is read, its first row has the names. Values from CSV are texts.
- **API calls:** with `contentType` `multipart/form-data`, a field of the body can be a file, or a list of them: `{ "body": { "title": "Report", "file": file } }`. With `file`, the body is the file itself. With `responseFormat` `file`, the answer is `response.file`.
- **Saving once:** a repeated attempt doesn't save the file again. Pipelines use `POST /api/<collection>/save-file` for this, which exists only while pipelines are on. **Replay** of an event doesn't save it again either.
- **Rights:** the API client **Kestra pipelines** needs a role that may read or write the collection, also for private files. The types of files that the collection accepts apply.
- **Limits:** 100 MB for a file, 5 MB for content that is read, 1,000 files in a zip file. Mzinga itself accepts files up to `UPLOADS_FILE_SIZE_BYTES`, 5 MB by default.

### Cloud storage

The step **Cloud storage** works with files in Amazon S3, Google Cloud Storage, Azure Blob Storage and Alibaba Cloud OSS. The type of its credential says which one it is.

| `task`   | What                                                                      | The next step gets                                      |
| -------- | ------------------------------------------------------------------------- | ------------------------------------------------------- |
| `list`   | The files whose names start with `prefix`, folders included               | `found`: a list of `{ name, size, modified }`           |
| `read`   | Takes the file `key`                                                      | `file`, as in [Files in pipelines](#files-in-pipelines) |
| `write`  | Writes `file` under the name `key`. A file with the same name is replaced | `stored`: `{ bucket, name }`                            |
| `delete` | Deletes the file `key`                                                    | `deleted`: its name                                     |

Every CSV file in a folder becomes documents of a collection:

```json
{
  "steps": [
    {
      "blockType": "storage",
      "name": "Look for files",
      "task": "list",
      "credential": "aws-reports",
      "bucket": "example-reports",
      "prefix": "\"incoming/\""
    },
    {
      "blockType": "forEach",
      "name": "Each file",
      "items": "found",
      "steps": [
        {
          "blockType": "storage",
          "name": "Take it",
          "task": "read",
          "credential": "aws-reports",
          "bucket": "example-reports"
        },
        {
          "blockType": "file",
          "name": "Read it",
          "task": "read",
          "readFormat": "csv"
        }
      ]
    },
    {
      "blockType": "jsonata",
      "name": "All rows",
      "expression": "[results.content]"
    }
  ],
  "publications": [{ "blockType": "mzinga", "collectionSlug": "orders" }]
}
```

- **Names:** `key`, `prefix` and `file` are JSONata. Without `key`, `write` uses the name of the file; `read` and `delete` use `name`, which each item of `found` has.
- **Long lists:** the step fails when it finds 1,000 files or more, instead of returning a part of them. Name a longer `prefix` then.
- **Google:** names with a plus sign are refused, because Kestra would use a file with a space in its place.
- **Errors** are repeated up to five times, for about a minute, also when a file doesn't exist. An attempt may take ten minutes.
- **Size:** there is no limit for a file that is read. It goes through the disk of Kestra, so use `size` in a condition when files can be very large.
- **Credentials:** see [below](#pipeline-credentials). They name the buckets that pipelines may use.

### Data lakes

The step **Data lake** runs SQL and loads rows. The type of its credential says where: `google` is BigQuery, `aws` is Athena, `alibaba` is MaxCompute; `databricks`, `fabric` (the warehouse of Microsoft Fabric) and `trino` are what they say. Tables of Iceberg, Delta Lake and Hudi are read and written through the system that knows them.

`database` is the dataset, database or project whose tables need no other name in front. In Databricks and Trino it is a catalog with a schema: `main.sales`. In Fabric it is the schema for `load`; in SQL, write the schema in front of each table, because Fabric takes `dbo` when there is none.

| `task`  | What                                       | The next step gets                                                                                                                                  |
| ------- | ------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `query` | Runs one statement, `sql`                  | `rows`: a list. With `result` set to `csv` or `json`: `file`, as in [Files in pipelines](#files-in-pipelines). When the SQL changes data: `changed` |
| `load`  | Adds `rows`, a list of objects, to `table` | `loaded`: `{ table, rows }`                                                                                                                         |

The orders of a customer, whenever the customer changes:

```json
{
  "steps": [
    {
      "blockType": "lake",
      "name": "Orders",
      "task": "query",
      "credential": "warehouse",
      "database": "sales",
      "sql": "SELECT id, total FROM orders WHERE customer = :customer AND status IN :open ORDER BY id LIMIT 100",
      "values": "{ \"customer\": data.doc.code, \"open\": [\"new\", \"paid\"] }"
    },
    {
      "blockType": "jsonata",
      "name": "Summary",
      "expression": "{ \"customer\": input.data.doc.code, \"open\": $sum(rows.total) }"
    }
  ],
  "publications": [
    { "blockType": "mzinga", "collectionSlug": "customer-summaries" }
  ]
}
```

- **Values:** write `:name` in the SQL and give the value in `values` (JSONata; without it, all that the step gets). A value is a text, a number, `true`, `false`, `null` or a list of them, and stays a value whatever is in it. A name without a value stops the step. The name of a table or column can't be a value.
- **Dates** go as texts: `WHERE day >= CAST(:from AS DATE)`.
- **What SQL may do:** `SELECT` and `WITH`; with a credential that may change data also `INSERT`, `UPDATE`, `DELETE` and `MERGE`. One statement for each step, only on the datasets of the credential, and no backslash between quotes. Create tables in the data lake itself. In MaxCompute, `UPDATE`, `DELETE` and `MERGE` need a transactional or Delta table; in Athena, an Iceberg table; in Trino, it depends on the connector.
- **Fabric:** words that begin a statement of T-SQL, such as `USE` or `OPEN`, are refused, because T-SQL runs several statements without a `;`. When one is a name, write `[open]`. `true` and `false` become `1` and `0`.
- **Many rows:** a list has at most 1,000 rows, otherwise the step fails instead of passing on a part. A file has no limit.
- **CSV files** have the names of the columns in the first line. From Athena the columns can be in another order than in the query. Between two data lakes, use `json`: it goes by name.
- **Loading:** BigQuery takes a list of any length, or with `source` set to `file` a file (`fileFormat`: `csv`, `json` or `parquet`; the columns of a CSV file go by position), and with `replace` the new rows take the place of all others. The others take at most 1,000 rows at once, through an `INSERT`: for more, write files with the step [Cloud storage](#cloud-storage).
- **Errors:** a query that only reads is repeated up to five times. A change or a load is not, because it could be made twice. Each may take 30 minutes.
- **Cost:** see `queryGigabytes` and `queryResults` in the [credentials](#pipeline-credentials).

### For each item of a list

```json
{
  "blockType": "forEach",
  "name": "Close each issue",
  "items": "response.body.issues.{ \"id\": id, \"by\": $$.input.data.doc.name }",
  "onItemError": "continue",
  "steps": [
    {
      "blockType": "http",
      "name": "Close",
      "url": "https://tracker.example.com/issues",
      "method": "PATCH",
      "credential": "tracker",
      "request": "{ \"path\": \"/\" & id, \"body\": { \"state\": \"closed\", \"comment\": \"Closed by \" & by } }"
    }
  ]
}
```

- **List:** `items` is JSONata that returns at most 1,000 items. Without it, the list is all that the step gets. A single value counts as a list of one, nothing as an empty list.
- **Steps:** up to 10 steps of every other type, for eight items at a time. The first gets the item and nothing else: put into each item what its steps need, like `by` above.
- **Result:** the next step gets `{ "input": …, "results": […], "failed": [{ "index": …, "item": … }] }`: what this step got, the results in the order of the list, and the items that failed.
- **When an item fails:** `stop` (the default) ends the run, and nothing is published. Items that already ran stay done. `continue` goes on with the others; the run then ends with a warning, and nobody gets an email. In Kestra, each item has a run of its own; the log of the main run names the ones that failed.
- **Pace:** `atOnce` (1 to 8) and `pauseSeconds` (up to 60, after each item) for servers that limit their calls. The pause can last a second or two longer.
- **To write into Mzinga,** publish the list instead: one publication takes all records at once.
- **Large events:** Kestra keeps a copy of the event with each item. A run stops when the event's size times the number of items is above 100 million characters.

### All pages of a list

`pages` of a GET or POST step says where the next page is. `response.body` is then one list with the items of all pages.

```json
{
  "blockType": "http",
  "name": "All users",
  "url": "https://tenant.example.com/api/users?limit=100",
  "method": "GET",
  "credential": "mzinga",
  "pages": {
    "type": "page",
    "parameter": "page",
    "items": "docs",
    "more": "hasNextPage"
  }
}
```

| `type`    | The next page is                                                                 | Example                                                                                                                                                                                      |
| --------- | -------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `link`    | in the `Link` header                                                             | GitHub, GitLab: no other setting                                                                                                                                                             |
| `address` | an address in the field `next`                                                   | Microsoft Graph: `"next": "@odata.nextLink", "items": "value"`                                                                                                                               |
| `cursor`  | a value in the field `next` or the header `nextHeader`, sent back as `parameter` | Jira: `"next": "nextPageToken", "parameter": "nextPageToken", "items": "issues"`. Azure DevOps: `"nextHeader": "x-ms-continuationtoken", "parameter": "continuationToken", "items": "value"` |
| `page`    | the next number in `parameter`                                                   | Mzinga: see above                                                                                                                                                                            |
| `offset`  | the number of items to skip, in `parameter`                                      | `"parameter": "startAt", "items": "values"`                                                                                                                                                  |

- **The end** is an empty page, or no next address or cursor. `more` names a field that is true while there are more pages, `last` one that is true on the last page.
- **`items`** is the field with the list. Without it, the answer itself is the list.
- **`parameterIn: "body"`** puts the parameter into the JSON body of a POST, e.g. `"parameter": "variables.after"` for GraphQL.
- **All or nothing:** the run fails when there are more than `maxPages` pages (100, at most 1,000) or more than 20 million characters, or when a later page is refused.
- **Servers:** a next address must be on the step's own server, or on one of the credential's servers.

### Create or update

Look up, then create or update, depending on the answer:

```json
"steps": [
  { "blockType": "http", "name": "Look up", "url": "https://tracker.example.com/items", "method": "GET", "credential": "tracker",
    "request": "{ \"query\": { \"key\": data.doc.code } }" },
  { "blockType": "http", "name": "Create", "url": "https://tracker.example.com/items", "method": "POST", "credential": "tracker",
    "condition": "$count(response.body.items) = 0",
    "request": "{ \"body\": { \"key\": input.data.doc.code, \"title\": input.data.doc.title } }" },
  { "blockType": "http", "name": "Update", "url": "https://tracker.example.com/items", "method": "PATCH", "credential": "tracker",
    "condition": "$count(response.body.items) > 0",
    "request": "{ \"path\": \"/\" & response.body.items[0].id, \"body\": { \"title\": input.data.doc.title } }" }
]
```

### AI steps

A step with `blockType: "ai"` sends a text to an AI model. `task` says what for:

| `task`     | Needs                                                    | `answer` is                                                            |
| ---------- | -------------------------------------------------------- | ---------------------------------------------------------------------- |
| `ask`      | `instructions`, in plain words                           | a text                                                                 |
| `classify` | `classes`, 2 to 50                                       | one of the classes                                                     |
| `extract`  | `fields`, each with `name` and an optional `description` | an object with a text for each field, `null` when it isn't in the text |

```json
{
  "blockType": "ai",
  "name": "Read the invoice",
  "task": "extract",
  "credential": "our-ai",
  "input": "data.doc.text",
  "fields": [
    { "name": "number" },
    { "name": "due", "description": "The due date, as YYYY-MM-DD" }
  ]
}
```

- **The next step gets** `{ input, answer, model, tokens }`.
- **`input`** is JSONata for the text. Without it, the AI gets everything the step gets: send only what it needs, because the text goes to the provider.
- **Checked answers:** the run fails when the answer is empty, cut off at `maxTokens` (4,000), none of the classes, or has none of the fields. An AI can still be wrong: let a person check what matters.
- **A text can try to give the AI orders.** Don't let an answer alone decide something that can't be undone.
- **Repeats:** a call that fails is made up to five times. Each one can cost money.

The credential has the type `ai`: the provider, its key and the `models` that pipelines may use. A step takes the first model, or names another in `model`.

| `provider`                                 | `address`                                                                                        |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------ |
| `openai`, `gemini`, `anthropic`, `mistral` | none                                                                                             |
| `azure-openai`                             | the endpoint of the resource; `models` are the names of the deployments                          |
| `ollama`                                   | e.g. `http://ollama.example.com:11434`; no key                                                   |
| Amazon Bedrock, Google Vertex AI           | a credential of type `aws` or `google` with `models` and a `region`, instead of one of type `ai` |
| `compatible`                               | any server with an OpenAI-compatible API, such as vLLM, up to `/v1`; the key is optional         |

Only `admin` can set the address for `ollama` and `compatible`: it may be an internal server, and Kestra's block on internal addresses doesn't cover AI calls. `HOOKS_ALLOWED_URL_PATTERNS` counts for all providers.

### Translations

A step with `blockType: "translate"` writes a document in other languages, with [DeepL](https://developers.deepl.com/docs) or an AI. It keeps the layout, bold words, links and images.

```json
{
  "name": "Stories into Italian",
  "trigger": {
    "type": "event",
    "collectionSlug": "stories",
    "operations": ["create", "update"],
    "languages": ["en"]
  },
  "steps": [
    {
      "blockType": "translate",
      "name": "Italian",
      "collectionSlug": "stories",
      "from": "en",
      "to": ["it"],
      "credential": "deepl"
    }
  ]
}
```

| Setting                 | Choices                                                                                                                                               |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `from`, `to`            | The language to read, and one to ten to write. Choose `from` in the trigger's `languages` too, so that only changes of these texts start the pipeline |
| `credential`            | Type `deepl`, or one for [AI steps](#ai-steps). The texts are sent there                                                                              |
| `document`              | JSONata for the ID. Empty: `data.doc.id`, the document of the event                                                                                   |
| `fields`                | Names, e.g. `["title", "body"]`. Empty: every text, long text and rich text that has languages, also in blocks and lists                              |
| `saveAs`                | `draft` (default), `publish` or `keep`, as in [Writing to Mzinga](#writing-to-mzinga)                                                                 |
| `replaceCorrections`    | `false` (default): a text that a person wrote or corrected stays, also when the original changes                                                      |
| `formality`, `glossary` | Only DeepL: `more` or `less`, where the language has it; the ID of a glossary                                                                         |
| `model`, `instructions` | Only AI: one of the credential's models; what else it should know, e.g. names that stay as they are                                                   |

- **Only what changed is translated.** Mzinga remembers which text it translated, and what it wrote. This saves cost and keeps the wording stable.
- **Corrections** count for each text field; in a story, each column is one.
- **Checked:** when a text, a link or a bold word is missing in the translation, the run fails and nothing is written.
- **Never translated:** addresses, code, numbers and choices.
- **The next step gets** `{ input, translations }`. Each translation has `language`, `written` with the names of the fields, and `left` with the fields that stayed and the `reason`: `corrected`, `unchanged`, or `changed` when somebody saved the original in the meantime.
- **A machine makes mistakes:** let a person read the draft.
- **At most** one million characters for each document and language.

### How pipelines run

Mzinga turns each pipeline into a Kestra flow, about a second after you save it. Kestra's flows always follow Mzinga: changes made in Kestra are overwritten, and an empty Kestra gets all of them again.

In the backoffice, the pipeline form offers only the credentials that fit each place, checks JSONata while you type, and shows the state next to **Enabled**. Users whose only role is `pipelines-admin` see just pipelines and credentials in the menu.

`activation` in each pipeline says whether Kestra has it as it is defined now:

| `activation.status` | Meaning                                                                                 |
| ------------------- | --------------------------------------------------------------------------------------- |
| `active`            | It runs                                                                                 |
| `disabled`          | It is off, in Kestra too                                                                |
| `pending`           | Not in Kestra yet, or Kestra doesn't answer; `message` says which                       |
| `error`             | It can't run until you correct what `message` says. The other pipelines aren't affected |

- **Events are kept.** Mzinga records the event in the same transaction as the change ([outbox](#guaranteed-delivery-outbox)) and starts the run after it. While Kestra is down, or the pipeline has an error, its events wait. Disabling or deleting the pipeline drops the ones that wait.
- **At least once:** a run can happen twice, for example when Kestra stops at the wrong moment. Mzinga collections get each event once; HTTP targets get an `Idempotency-Key` header, the same for both. API calls in steps get one too, except `GET` and `DELETE`, with a different key for each item of a list.
- **Targets don't depend on each other.** Network errors and the answers 408, 409, 425, 429 and 5xx are repeated up to 25 times, over about ten minutes. When a target refuses the data, the others still get it, and the run fails at the end.
- **What a pipeline may write:** the first start creates the API client **Kestra pipelines**, with the `integration` role. Pipelines write to Mzinga collections as this client: an admin gives it the roles that the target collections ask for. Revoking its key or disabling it stops those writes.
- **Queues and topics:** each enabled pipeline that starts from an AMQP queue or a Kafka topic keeps two of Kestra's worker threads. Above the limit, the pipeline gets an `error` with the reason: raise `kestra.workerThreads` in the chart.
- **Old runs** are removed after 30 days.

#### Try an expression

Under each JSONata field of the form:

- **Try it** shows the result for sample data that you enter, or for the data of the last run. Kestra does the work, so the result is the one of a real run. It calls nothing, works before saving, and keeps no data. An expression may take ten seconds here.
- **Help for JSONata** opens a page with explanations and samples: `/assets/help/jsonata.html` on the backoffice. The [other help pages](#help-pages) explain the options, the sign-in to each system and whole samples.

Through the API: `POST /api/pipelines/preview` with `{ "expression": "…", "data": … }`, for everyone who may create pipelines. The answer is `{ "ok": true, "result": …, "isEmpty": false }` or `{ "ok": false, "message": "…" }`.

#### Runs

The pipeline form lists its runs under **Runs**, newest first, for everyone who may see the pipeline: owners with a custom role included.

- **Details:** each step and target with its state, its result and what went wrong. Failed items of a "for each" step have their number.
- **Run now:** starts a real run by hand, with an event or message that you enter. Kestra doesn't run a disabled pipeline.
- **Run again:** the same data with the pipeline as it is now. When the run of an event failed and the pipeline hasn't changed, it is a retry: targets that already have the event don't get it twice. Otherwise all targets get the data again.
- **Stop:** a call that is under way ends first.
- **Who:** seeing runs needs the right to read the pipeline; starting, repeating and stopping them the right to change it. When a pipeline uses, or used in an earlier version, an administration collection, only admins see its runs.
- **Recorded:** runs started, repeated or stopped are in the audit log. The results show the data that went through, personal data included.

The same through the API, also with an API key:

| Request                                       | What                                                                                                                                                                                                                                            |
| --------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/pipelines/:id/runs`                 | The runs. `page`, `limit` (10, at most 100), `state`: `waiting`, `running`, `succeeded`, `warning`, `failed` or `stopped`                                                                                                                       |
| `GET /api/pipelines/:id/runs/:run`            | One run with its steps and messages                                                                                                                                                                                                             |
| `GET /api/pipelines/:id/runs/:run/data/:step` | What started it (`start`) or the result of a step (`step1`, `step2`…), up to 1 MB                                                                                                                                                               |
| `POST /api/pipelines/:id/runs`                | Starts a run. Body: `{ "data": … }`, the event or message; nothing for a schedule. An event has the form `{ "data": { "operation": "create", "doc": { … } } }`, as in `data/start` of an earlier run; without the record it is refused with 400 |
| `POST /api/pipelines/:id/runs/:run/repeat`    | Runs it again; the answer has the `id` of the new run                                                                                                                                                                                           |
| `POST /api/pipelines/:id/runs/:run/stop`      | Stops it                                                                                                                                                                                                                                        |

#### Kestra's own pages

**Open in Kestra**, next to **Enabled**, opens the pipeline in Kestra's own pages. They come through the backoffice, at `/kestra` on the same host name and with the same login: Kestra has no address of its own.

- **Look:** each run with its steps, their inputs and outputs, the logs and the flow that Mzinga made.
- **Test:** **Execute** starts a run by hand and shows an example of what to enter: an event, or the message of a queue or topic. **Replay**, **Restart** and **Kill** work too. Such a run is a real one: it calls the targets. Each **Execute** counts as new, also with the event of an earlier run. **Replay** repeats an event: Mzinga collections that already have it aren't written again. When a server refused the data, use **Replay**: **Restart** goes on after the call and doesn't repeat it. Kestra doesn't run a disabled pipeline.
- **No changes:** pipelines are changed only in Mzinga. Everything else in Kestra is refused, also for admins.
- **Who:** `admin` and `pipelines-admin`, logged in to the backoffice; API keys don't work here. Only admins open pipelines that use, or used in an earlier version, an administration collection.
- **Recorded:** runs started, replayed, restarted or killed by hand are in the audit log, with the user.
- **What the runs contain:** inputs and outputs show the data that went through, personal data included. Keys sent in an address and tokens received in a header are hidden.

#### Settings

| Variable                                                                | Default | What                                                                         |
| ----------------------------------------------------------------------- | ------- | ---------------------------------------------------------------------------- |
| `MZINGA_KESTRA_URL`, `MZINGA_KESTRA_USERNAME`, `MZINGA_KESTRA_PASSWORD` |         | Kestra's API                                                                 |
| `MZINGA_KESTRA_API_KEY`                                                 |         | Key of the API client; Kestra has the same one                               |
| `MZINGA_KESTRA_CALLBACK_URL`                                            |         | Address of the api for Kestra, inside the cluster                            |
| `MZINGA_KESTRA_WORKER_THREADS`                                          |         | Kestra's worker threads. Without it, there is no limit for queues and topics |
| `MZINGA_KESTRA_RETENTION_DAYS`                                          | `30`    | Days that runs are kept                                                      |

The chart sets all of them.

### Pipeline credentials

**Jira, Azure DevOps, GitHub, GitLab, Microsoft Teams and Slack, step by step:** **Connect a system** above the list of credentials (`/admin/connect-system`) shows every click, also in the other system, and has one box for each thing to bring back. **Test and save** signs in to the system from Mzinga before anything is saved, and says in plain words what to correct. The type, servers and headers follow from the answers. The test for sending to Teams writes a short message to the channel; the others only read. It needs a way out from the backoffice to `*.atlassian.net`, `dev.azure.com`, `api.github.com`, `gitlab.com`, `slack.com`, `login.microsoftonline.com`, `graph.microsoft.com` or `*.api.powerplatform.com`, and follows `HOOKS_ALLOWED_URL_PATTERNS`; without it, **Save it anyway** skips the test. A **Work tool** step can leave its address empty: the credential has it.

**Another system and manual setup** on the same page opens the form with all settings. **System** (`system`) offers the same systems, also Jira, Azure DevOps, GitHub and GitLab on your own server: it sets the type and says what to enter. **Address of the system** (`systemAddress`, for example `https://gitlab.example.com`) is where a **Work tool** step without its own address goes; **Servers** can then stay empty. The guides have a link to this form too. Kestra refuses private addresses by default: for a server that is only in your own network, allow its addresses in Kestra (`kestra.http.deniedAddresses`) and in the network policies.

The **Pipeline credentials** collection (`/api/pipeline-credentials`) holds what pipelines sign in with. It comes with the same setting as pipelines, and with the same access: `admin` and `pipelines-admin` work with all of them, a custom role with **Can define pipelines** with the ones its users own.

| `type`                  | Signs in with                                                                                                                         |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `basic`                 | User name and password                                                                                                                |
| `bearer`                | A fixed bearer token                                                                                                                  |
| `api-key`               | A key in a header or query parameter of your choice                                                                                   |
| `headers`               | Several secret headers                                                                                                                |
| `oauth2`                | OAuth 2.0 client credentials: every run asks `tokenUrl` for a token                                                                   |
| `login`                 | A login request: every run sends `loginFields` to `loginUrl` and uses the token from the answer                                       |
| `amqp`, `kafka`, `smtp` | The connection to a broker or mail server                                                                                             |
| `ai`                    | The key of an [AI provider](#ai-steps)                                                                                                |
| `aws`                   | An access key, for S3, Athena and Bedrock                                                                                             |
| `google`                | The key file of a service account, for Cloud Storage, BigQuery and Vertex AI                                                          |
| `azure-storage`         | The key of a storage account, or a SAS token                                                                                          |
| `alibaba`               | An access key, for OSS and MaxCompute                                                                                                 |
| `deepl`                 | The key of a DeepL account; `deeplPlan` is `free` or `pro`                                                                            |
| `databricks`            | An access token, for the SQL warehouse at `host` and `httpPath`                                                                       |
| `fabric`                | An app registration in Microsoft Entra ID (`tenantId`, `clientId`, client secret), for the warehouse `warehouseId` at `sqlEndpointId` |
| `trino`                 | A user name, and a password if the server asks for one                                                                                |

For an API that gives a new token for a user name and password:

```json
{
  "name": "orders-api",
  "type": "login",
  "hosts": ["api.example.com"],
  "loginUrl": "https://auth.example.com/session",
  "loginFormat": "json",
  "loginFields": [
    { "name": "username", "value": "[USERNAME]" },
    { "name": "password", "value": "[PASSWORD]" }
  ],
  "tokenIn": "body",
  "tokenPath": "data.accessToken",
  "sendIn": "header",
  "sendName": "Authorization",
  "sendPrefix": "Bearer"
}
```

Pipelines then only name it: `"credential": "orders-api"`. With `"tokenIn": "header"`, `tokenPath` is the name of the header that has the token; that token can be read in the data of the run, one from the body is kept encrypted.

- **Secret values are never stored in the database and never returned.** They go to the Kubernetes Secret that Kestra reads. `storedSecrets` says which ones have a value. Leave a secret out of an update to keep it.
- **Saving a secret restarts Kestra**, which takes about a minute. Other changes don't.
- **Servers:** a credential is only sent to its `hosts` (`api.example.com`, or `*.example.com` for the names below it); a pipeline that names another server is refused. Adding a server, or changing where a token is requested or which broker is used, needs the secrets again.
- **Clouds:** `buckets` and `models` are the only ones that pipelines may use; an `aws` or `google` credential needs at least one of these or `datasets`. Give the key no more rights than that. With `storageAddress`, an `aws` credential works with another server that speaks S3, such as MinIO; only `admin` can set it.
- **Data lakes:** `datasets` are the only datasets (BigQuery), databases (Athena), projects (MaxCompute) or schemas (Fabric: `dbo`; Databricks and Trino: `main.sales`) that pipelines may use, and `lakeAccess` says whether they may only `read` or also `change` data. Mzinga checks this in the SQL; views and functions in the data lake can read elsewhere, so give the account itself the same limits.
  - BigQuery: a query that would read more than `queryGigabytes` (100 by default) fails without a cost.
  - Databricks, Fabric and Trino: set limits for time and cost there.
  - Trino: a password needs `tls`, with a certificate from a public authority.
  - Athena: `queryResults` is the folder in S3 where it writes the rows, e.g. `s3://example-results/athena/`; let a rule of the bucket delete them. Kestra can't limit the cost of a query: do it in Athena's workgroup.
- **Google:** from the key file, Mzinga keeps only what signing in needs, and always signs in at Google. Files for other kinds of accounts are refused.
- **Internal servers:** only `admin` can name an internal server for `amqp`, `kafka`, `smtp` and `trino`: a private address, a name without a domain, or one that ends with `.local`, `.internal` or `.svc`. Kestra's block on internal addresses covers HTTP only; the network policy of the Helm chart protects the rest.
- `HOOKS_ALLOWED_URL_PATTERNS` counts for every server of a credential, brokers and mail servers included.
- `name` and `type` can't be changed. A credential that a pipeline uses can't be deleted (`409`).
- Only where the [Helm chart](https://github.com/mzinga-io/helm-charts) installed Kestra (`kestra.enabled`): elsewhere saving a secret answers `501`. When Kubernetes refuses the change, the answer is `502` and nothing is saved.
- Changes are in the audit log, without the values. Webhooks don't get this collection.

## Bulk upsert by external ID

Collections that hold data owned by another system (an ERP, a CRM, a data pipeline) can accept idempotent bulk writes keyed on that system's identifier.

1. **Opt in per collection** with its `custom` config (for a custom entity, the `custom` property of its JSON definition):

   ```json
   { "custom": { "externalIdField": "erpCode", "readModel": false } }
   ```

   - `externalIdField`: a top-level, non-localized `text`, `email` or `number` field. On the first call Mzinga creates a unique index on it (documents where it is missing are left out). If existing documents share a value, the call answers `409` until the duplicates are removed.
   - `readModel` (optional): `true` when the collection is only a copy of data owned elsewhere. It allows `events: "none"`.

2. **Call** `POST /api/<slug>/upsert` as any authenticated caller (an API client is the usual choice):

   ```json
   {
     "docs": [
       { "erpCode": "A-100", "title": "Created or updated" },
       { "erpCode": "A-200", "op": "delete" }
     ],
     "events": "perRecord"
   }
   ```

   - Up to 500 items per call. `op` is `upsert` (default) or `delete`.
   - Every item goes through the normal API with the caller's permissions: access control, access rules, validation, hooks and versions all apply.
   - `events`: `perRecord` (default) sends the usual event for each created, updated or deleted document. `none` sends no events and is accepted only on read models. `summary` will come with guaranteed delivery.
   - The response counts `created`, `updated`, `deleted`, `notFound` (delete of an unknown ID) and `failed`, and lists each item with its Mzinga `id` or its error. One failed item doesn't stop the others.
   - **`Idempotency-Key` header** (optional, up to 128 letters, digits, `.`, `_`, `:`, `-`): a repeated call with the same key and body returns the stored response with `Idempotent-Replayed: true`; the same key with a different body answers `422`; a call still running answers `409`. Keys are kept for `INGESTION_IDEMPOTENCY_TTL_HOURS` (default `24`) per collection and caller.
   - `INGESTION_CONCURRENCY` (default `8`, at most `32`) limits how many items of one call are written at the same time.

Collections without `custom.externalIdField` are not changed.

## Receiving webhooks from other systems

Tools such as GitLab, Azure DevOps and Jira can push their events to Mzinga with their own webhooks, with no code in between: each event becomes a document of a custom entity, and from there it is served by the REST and GraphQL APIs, sent to event subscriptions and to real-time clients like any other document. Mzinga 0.x tenants used this model; it works the same in 2.0, with an API client instead of a user API key.

1. **Define a custom entity per source** (**Admin > Custom Entities**, or `POST /api/customEntities` as an admin) whose fields are the top-level keys of the payload you want to keep. Use `json` fields for nested objects. Mzinga keeps the fields the entity defines and ignores the rest of the payload, including a top-level `id`: documents get their own ID. Publish the definition (`"_status": "published"`); it is served within about a second (`applyStatus: "applied"`).
2. **Create an API client** for the source (**Admin > API clients**), with the `integration` role, and give that role `create` in the entity's `accessByRoles` (plus `update` and `delete` for upserts). Generate its key.
3. **Point the webhook at Mzinga:** `POST https://<api host>/api/<slug>` with the header `Authorization: api-clients API-Key <key>`. A request without a valid key answers `403`.

Two models:

- **One document per event** (`POST /api/<slug>`): the payload as the tool sends it, as an event log. Works with any tool that can add a header.
- **One document per item, kept current** (`POST /api/<slug>/upsert`, see [Bulk upsert by external ID](#bulk-upsert-by-external-id)): needs a tool that lets you write the body, such as Jira Automation, because the body must be `{ "docs": [ ... ] }`.

Things to know:

- The API key is the authentication. Mzinga doesn't check the tools' own secrets or signatures (`X-Gitlab-Token`, signing tokens). Use HTTPS, one API client per source, and rotate the key from the backoffice.
- Header values are visible to whoever can edit the webhook in the tool: give the API client only the `integration` role and only the entities it writes.
- Coming from 0.x, where integrations sent `Authorization: users API-Key <key>`: at the first start, Mzinga apps 2.0 copies each enabled user key to an API client `user:<email>` with the same roles and the same key, so only the header changes (see [API clients](#api-clients-application-credentials)).
- Write access for `integration` comes only from the entity's `accessByRoles`; access rules can narrow it further.
- **A tool that can't send a header:** let anyone create records, and nobody but admins read them, with `safeAccess` on the entity: `"create": "() => true"`, `"read": "({ req }) => Boolean(req.user?.roles?.includes('admin'))"`. Anyone who knows the address can then send records, so treat them as unverified: check the values that matter against the tool's own API before acting on them.
- **Act on what arrives:** a [pipeline](#pipelines) with an `event` trigger on the entity starts for each webhook. Its `condition` picks the events that matter.

### GitLab (one document per event)

Custom entity `gitlab-events`:

```json
{
  "name": "GitLab events",
  "slug": "gitlab-events",
  "_status": "published",
  "jsonDefinition": {
    "json": {
      "admin": { "useAsTitle": "object_kind", "group": "Integrations" },
      "accessByRoles": {
        "create": ["admin", "integration"],
        "read": ["admin", "editor", "integration"],
        "update": ["admin"],
        "delete": ["admin"]
      },
      "fields": [
        { "name": "object_kind", "type": "text", "required": true },
        { "name": "event_type", "type": "text" },
        { "name": "user", "type": "json" },
        { "name": "project", "type": "json" },
        { "name": "object_attributes", "type": "json" },
        { "name": "labels", "type": "json" },
        { "name": "changes", "type": "json" }
      ]
    }
  }
}
```

In GitLab, **Settings > Webhooks > Add new webhook** on the project or group:

- **URL:** `https://api.tenant.example.com/api/gitlab-events`
- **Custom headers:** `Authorization` = `api-clients API-Key <key>`
- **Trigger:** for example **Issues events** and **Merge request events**.

GitLab posts, for an issue (shortened):

```json
{
  "object_kind": "issue",
  "event_type": "issue",
  "user": { "id": 1, "name": "Ada Example", "username": "ada" },
  "project": {
    "id": 42,
    "name": "Portal",
    "path_with_namespace": "example-group/portal"
  },
  "object_attributes": {
    "id": 301,
    "iid": 23,
    "title": "Login page times out",
    "state": "opened",
    "action": "update"
  },
  "labels": [{ "id": 7, "title": "bug" }],
  "changes": {
    "labels": { "previous": [], "current": [{ "id": 7, "title": "bug" }] }
  },
  "repository": { "name": "Portal" }
}
```

Mzinga answers `201` and stores the document with its own `id`, `createdAt` and `updatedAt`. `repository` isn't a field of the entity, so it isn't stored.

### Azure DevOps (one document per event)

Custom entity `azure-devops-events`, with the fields `eventType` (`text`, required), `notificationId` (`number`), `publisherId` (`text`), `message`, `resource` and `resourceContainers` (`json`), and `createdDate` (`date`); same `accessByRoles` as above.

In Azure DevOps, **Project settings > Service hooks > Create subscription > Web Hooks**:

- **Trigger:** for example **Work item created** or **Work item updated**, with filters if needed.
- **URL:** `https://api.tenant.example.com/api/azure-devops-events`
- **HTTP headers:** `Authorization:api-clients API-Key <key>` (one `key:value` per line).
- **Resource details to send:** **All**.

Azure DevOps posts (shortened):

```json
{
  "subscriptionId": "00000000-0000-0000-0000-000000000000",
  "notificationId": 5,
  "id": "27646e0e-b520-4d2b-9411-bba7524947cd",
  "eventType": "workitem.updated",
  "publisherId": "tfs",
  "message": {
    "text": "Bug #5 (Some great new idea!) updated by Jamal Hartnett."
  },
  "resource": {
    "workItemId": 5,
    "rev": 2,
    "fields": { "System.State": { "oldValue": "New", "newValue": "Approved" } },
    "revision": {
      "fields": {
        "System.Title": "Some great new idea!",
        "System.WorkItemType": "Bug"
      }
    }
  },
  "resourceVersion": "1.0",
  "resourceContainers": {
    "project": { "id": "be9b3917-87e6-42a4-a549-2bc06a7a878f" }
  },
  "createdDate": "2026-12-20T09:00:00.000Z"
}
```

The payload's own `id` isn't stored: the document gets a Mzinga ID, and `notificationId` stays as a field.

### Jira (one document per issue, kept current)

Jira Cloud's own webhooks can't send an `Authorization` header. Use a Jira **Automation** rule with the **Send web request** action, which can, and which lets you write the body, so each issue is one document kept up to date.

Custom entity `jira-issues`, with `issueKey` as external ID:

```json
{
  "name": "Jira issues",
  "slug": "jira-issues",
  "_status": "published",
  "jsonDefinition": {
    "json": {
      "admin": { "useAsTitle": "summary", "group": "Integrations" },
      "custom": { "externalIdField": "issueKey" },
      "accessByRoles": {
        "create": ["admin", "integration"],
        "read": ["admin", "editor", "integration"],
        "update": ["admin", "integration"],
        "delete": ["admin", "integration"]
      },
      "fields": [
        { "name": "issueKey", "type": "text", "required": true },
        { "name": "summary", "type": "text" },
        { "name": "status", "type": "text" },
        { "name": "issueType", "type": "text" }
      ]
    }
  }
}
```

The Automation rule:

- **Trigger:** for example **Work item created**, **Work item transitioned** and **Work item updated** (one rule per trigger, or a multi-trigger rule).
- **Action: Send web request**
  - **Web request URL:** `https://api.tenant.example.com/api/jira-issues/upsert`
  - **HTTP method:** `POST`
  - **Headers:** `Authorization` = `api-clients API-Key <key>`, `Content-Type` = `application/json`
  - **Web request body:** **Custom data**:

    ```text
    { "docs": [ {
      "issueKey": "{{issue.key}}",
      "summary": {{issue.summary.asJsonString}},
      "status": {{issue.status.name.asJsonString}},
      "issueType": {{issue.issueType.name.asJsonString}}
    } ] }
    ```

  `asJsonString` adds the quotes and escapes the text. For a deleted issue, a rule on **Work item deleted** sends `{ "docs": [ { "issueKey": "{{issue.key}}", "op": "delete" } ] }`.

The first call creates the document, the next ones update it:

```json
{
  "created": 0,
  "updated": 1,
  "deleted": 0,
  "notFound": 0,
  "failed": 0,
  "results": [
    {
      "index": 0,
      "externalId": "PORTAL-123",
      "status": "updated",
      "id": "6b279ac9f57c5f2791e2aa12"
    }
  ]
}
```

References: [GitLab webhooks](https://docs.gitlab.com/user/project/integrations/webhooks/), [Azure DevOps Web Hooks](https://learn.microsoft.com/en-us/azure/devops/service-hooks/services/webhooks?view=azure-devops), [Jira Automation actions](https://support.atlassian.com/cloud-automation/docs/jira-automation-actions/) and [JSON smart value functions](https://support.atlassian.com/cloud-automation/docs/jira-smart-values-json-functions/).

---

## File Storage

Upload collections (`files`, `media`, `videos`, `assets`, and custom entities with `upload`) store files on the local file system by default, under `<TENANT>/uploads/<collection>`. Set `STORAGE_PROVIDER` to store them in Amazon S3 (or an S3-compatible service), Azure Blob Storage or Google Cloud Storage instead.

Uploading works the same way for every provider: send a `multipart/form-data` `POST` to `/api/<collection>` with the file in the `file` part. Downloads work in two ways:

1. **Through the Mzinga API:** `GET /uploads/<collection>/<filename>` (the document's `url` field). Mzinga checks the collection's read access, then streams the file from storage.
2. **Directly from storage with a signed URL:** `GET /api/<collection>/<id>/signed-url`. Mzinga checks the caller's read access to the document. If the check passes, it returns a short-lived, read-only URL that downloads the file straight from the bucket or container, without going through Mzinga.

   ```bash
   curl -H "Authorization: JWT $TOKEN" \
     "https://api.example.com/api/files/<id>/signed-url?disposition=attachment&expiresIn=300"
   # {"url":"https://...","expiresAt":"...","expiresIn":300,"filename":"report.pdf"}
   ```

   Query parameters: `expiresIn` (seconds, up to `STORAGE_SIGNED_URL_MAX_EXPIRES_SECONDS`), `disposition` (`attachment` or `inline`), `size` (an image size name), and `redirect=true` to get a `302` redirect instead of JSON.

The buckets and containers can stay private. Files are only reachable through the API or a signed URL.

### Configuration

None of these keys may start with `MZINGA_PUBLIC_` or `PAYLOAD_PUBLIC_`, so they are never sent to the admin UI. Put credentials in a Kubernetes Secret or your secret manager, not in a ConfigMap.

| Key                                      | Description                                                                                                          | Default                |
| ---------------------------------------- | -------------------------------------------------------------------------------------------------------------------- | ---------------------- |
| `STORAGE_PROVIDER`                       | `local`, `s3`, `azure` or `gcs`.                                                                                     | `local`                |
| `STORAGE_COLLECTIONS`                    | Comma-separated upload collection slugs to move to cloud storage.                                                    | all upload collections |
| `STORAGE_PREFIX`                         | Root folder in the bucket or container. Each collection gets its own subfolder (`<prefix>/<collection>/<filename>`). | value of `TENANT`      |
| `STORAGE_SIGNED_URLS_ENABLED`            | Enable the `signed-url` endpoint (`true` or `false`).                                                                | `true`                 |
| `STORAGE_SIGNED_URL_EXPIRES_SECONDS`     | Default lifetime of a signed URL.                                                                                    | `900`                  |
| `STORAGE_SIGNED_URL_MAX_EXPIRES_SECONDS` | Largest lifetime a caller may request (at most 604800).                                                              | `3600`                 |

**Amazon S3 and S3-compatible services** (`STORAGE_PROVIDER=s3`)

| Key                                        | Description                                                                                                 | Required |
| ------------------------------------------ | ----------------------------------------------------------------------------------------------------------- | -------- |
| `S3_BUCKET`                                | Bucket name.                                                                                                | Yes      |
| `S3_REGION`                                | Region. `AWS_REGION` is used if this is not set.                                                            | Yes      |
| `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | Static credentials. Leave both empty to use the default AWS credential chain (IAM role, IRSA, environment). | No       |
| `S3_ENDPOINT`                              | Custom endpoint for S3-compatible services.                                                                 | No       |
| `S3_FORCE_PATH_STYLE`                      | `true` for services that need path-style URLs.                                                              | No       |

**Azure Blob Storage** (`STORAGE_PROVIDER=azure`)

| Key                                                       | Description                                                                                                                                                                                                                                                                                                          | Required |
| --------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| `AZURE_STORAGE_CONTAINER_NAME`                            | Container name.                                                                                                                                                                                                                                                                                                      | Yes      |
| `AZURE_STORAGE_CONNECTION_STRING`                         | Connection string with `AccountKey`.                                                                                                                                                                                                                                                                                 | Yes\*    |
| `AZURE_STORAGE_ACCOUNT_NAME`, `AZURE_STORAGE_ACCOUNT_KEY` | Alternative to the connection string.                                                                                                                                                                                                                                                                                | Yes\*    |
| `AZURE_STORAGE_USE_DEFAULT_CREDENTIAL`                    | `true` to sign in without a key, with `DefaultAzureCredential` (AKS workload identity, managed identity, or a service principal in `AZURE_CLIENT_ID`/`AZURE_TENANT_ID`/`AZURE_CLIENT_SECRET`). Needs `AZURE_STORAGE_ACCOUNT_NAME` or `AZURE_STORAGE_ACCOUNT_URL`; can't be combined with a key or connection string. | Yes\*    |
| `AZURE_STORAGE_ACCOUNT_URL`                               | Blob endpoint, if it isn't `https://<account>.blob.core.windows.net` (for example a private endpoint).                                                                                                                                                                                                               | No       |
| `AZURE_STORAGE_ALLOW_CONTAINER_CREATE`                    | `true` to create the container at startup. It is created private.                                                                                                                                                                                                                                                    | No       |

\*Use one of the three ways to sign in.

**Google Cloud Storage** (`STORAGE_PROVIDER=gcs`)

| Key               | Description                                                                                                                                                                             | Required |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| `GCS_BUCKET`      | Bucket name.                                                                                                                                                                            | Yes      |
| `GCS_PROJECT_ID`  | Project ID.                                                                                                                                                                             | No       |
| `GCS_CREDENTIALS` | Service account key as JSON. Alternatively, use `GCS_KEY_FILENAME` (path to the key file). Leave both empty to use Application Default Credentials (for example GKE Workload Identity). | No       |
| `GCS_ENDPOINT`    | Custom API endpoint, for example an emulator or a Private Service Connect endpoint. Signed URLs use it too.                                                                             | No       |

The Mzinga API needs read, write and delete permissions on the bucket or container. To sign URLs without a key, it also needs these:

- **GCS with Application Default Credentials:** `roles/iam.serviceAccountTokenCreator` on its own service account.
- **Azure with `AZURE_STORAGE_USE_DEFAULT_CREDENTIAL`:** the Storage Blob Delegator role, besides Storage Blob Data Contributor. URLs are then user delegation SAS.

### Things to know

- **Signed URLs are bearer links:** anyone who has one can download the file until it expires. Keep lifetimes short. Revoking a user's access doesn't invalidate URLs already given to them.
- **Existing files aren't moved automatically:** see [Moving existing files](#moving-existing-files).
- **Upload size:** `UPLOADS_FILE_SIZE_BYTES` (default 5 MB) still applies to uploads through the API.

### Moving existing files

Files uploaded while Mzinga used local storage stay on the volume when you change `STORAGE_PROVIDER`. Their documents have no `prefix`, so Mzinga can't find them in the bucket until they are moved. The migration script copies them and updates the documents:

1. Set the cloud storage variables, exactly as the app will use them.
2. Make the old upload folders readable at the same path the app used (`<TENANT>/uploads/<collection>`), for example by running the script in a pod that mounts the tenant volume.
3. Check what would happen, without changing anything:

   ```bash
   npm run storage:migrate -- --dry-run
   # in the container image:
   MZINGA_CONFIG_PATH=dist/mzinga.config.js node dist/scripts/migrateUploadsToCloudStorage.js --dry-run
   ```

4. Run it without `--dry-run`. Use `--collections=files,media` to limit it to some collections.

For each document without a `prefix`, the script uploads the file and all its image sizes, and then sets the `prefix`. If a file is missing or an upload fails, the document is left as it was and reported; the script exits with code 1. Documents are updated directly in the database, so no hooks or webhooks run. You can run it again safely: documents that already have a `prefix` are skipped. The local files are not deleted.

---

## Best Practices

- **[Naming conventions for Git Branches — a Cheatsheet](https://medium.com/@abhay.pixolo/naming-conventions-for-git-branches-a-cheatsheet-8549feca2534)**
- **[Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/#specification):** A specification for adding human and machine readable meaning to commit messages
- **Use Consistent Naming:** Ensure that your page titles and file names are consistent to make navigation easier.
- **Organize Hierarchically:** Group related pages and files under parent folders for logical organization.
- **Regular Updates:** Keep your documentation up-to-date with project changes.
- **Use Templates:** For frequently used structures, create templates to standardize documentation.
