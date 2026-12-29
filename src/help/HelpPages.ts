import type { RequestHandler } from "express";
import { HelpHtml, ServeHelp } from "./HelpHtml";
import type { HelpContent } from "./HelpHtml";
import { HelpPath } from "./HelpPaths";
import {
  ACCESS_RULES_HELP,
  API_CLIENTS_HELP,
  AUDIT_LOG_HELP,
  DB_INDEXES_HELP,
  EVENT_SUBSCRIPTIONS_HELP,
  PERMISSIONS_HELP,
  ROLES_HELP,
  SCHEDULED_TASKS_HELP,
  USERS_HELP,
} from "./pages/Administration";
import { ASSISTANTS_HELP } from "./pages/Assistants";
import { CUSTOM_ENTITIES_HELP } from "./pages/CustomEntities";
import { PIPELINE_CREDENTIALS_HELP } from "./pages/PipelineCredentials";
import { PIPELINES_HELP } from "./pages/Pipelines";

export const HELP_PAGES: HelpContent[] = [
  ACCESS_RULES_HELP,
  API_CLIENTS_HELP,
  ASSISTANTS_HELP,
  AUDIT_LOG_HELP,
  CUSTOM_ENTITIES_HELP,
  DB_INDEXES_HELP,
  EVENT_SUBSCRIPTIONS_HELP,
  PERMISSIONS_HELP,
  PIPELINE_CREDENTIALS_HELP,
  PIPELINES_HELP,
  ROLES_HELP,
  SCHEDULED_TASKS_HELP,
  USERS_HELP,
];

/** Address and handler of each help page of the backoffice. */
export const HelpRoutes = (): [string, RequestHandler][] =>
  HELP_PAGES.map((page) => [HelpPath(page.id), ServeHelp(HelpHtml(page))]);
