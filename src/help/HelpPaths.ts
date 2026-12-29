/**
 * The help pages of the backoffice. Also used in the admin UI: keep it free of
 * Node imports.
 */
export const HELP_TITLES = {
  "access-rules": "Access rules",
  "api-clients": "API clients",
  assistants: "AI assistants",
  "audit-log": "Audit log",
  "custom-entities": "Custom entities",
  "db-indexes": "Database indexes",
  "event-subscriptions": "Event subscriptions",
  jsonata: "JSONata in pipelines",
  permissions: "Permissions",
  "pipeline-credentials": "Pipeline credentials",
  pipelines: "Pipelines",
  roles: "Roles",
  "scheduled-tasks": "Scheduled tasks",
  users: "Users",
} as const;

export type HelpId = keyof typeof HELP_TITLES;

export const HelpPath = (id: HelpId): string => `/assets/help/${id}.html`;
