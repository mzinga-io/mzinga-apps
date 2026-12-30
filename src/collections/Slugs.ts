import { ConfigLoader } from "../configs/ConfigLoader";
import { ASSISTANTS_SLUG } from "../mcp/signin/SignInModel";
import { PIPELINE_CREDENTIALS_SLUG } from "../pipelines/CredentialModel";
import { PIPELINES_SLUG } from "../pipelines/PipelineModel";
import { SCHEDULED_TASKS_SLUG } from "../scheduler/SchedulerConstants";
const Env = ConfigLoader?.LoadEnv() || {};

const Slugs = {
  Users: "users",
  Roles: "roles",
  ApiClients: "api-clients",
  AccessRules: "access-rules",
  McpAssistants: ASSISTANTS_SLUG,
  Stories: "stories",
  Tags: "tags",
  Media: "media",
  AlertTypes: "alertTypes",
  Alerts: "alerts",
  Files: "files",
  Videos: "videos",
  MediaGalleries: "mediaGalleries",
  Blocks: {
    Content: "content",
    EmbeddedForm: "embeddedForm",
    Media: "media",
    oEmbed: "oembed",
  },
  CustomEntities: "customEntities",
  Communications: "communications",
  Organizations: "organizations",
  Projects: "projects",
  Environments: "environments",
  Assets: "assets",
  Plugins: {
    Forms: "forms",
    FormSubmissions: "form-submissions",
  },
  AuditLog: "audit-log",
  AdminDBIndexes: "admin-dbindexes",
  EventSubscriptions: "event-subscriptions",
  ScheduledTasks: SCHEDULED_TASKS_SLUG,
  Pipelines: PIPELINES_SLUG,
  PipelineCredentials: PIPELINE_CREDENTIALS_SLUG,
  GetCollections() {
    return Env.PAYLOAD_PUBLIC_SLUGS_COLLECTIONS || "collections";
  },
};

export { Slugs };
