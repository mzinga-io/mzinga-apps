import { ConfigLoader } from "../configs/ConfigLoader";
import { PIPELINES_SLUG } from "../pipelines/PipelineModel";
import { SCHEDULED_TASKS_SLUG } from "../scheduler/SchedulerConstants";
const Env = ConfigLoader?.LoadEnv() || {};

const Slugs = {
  Users: "users",
  Roles: "roles",
  ApiClients: "api-clients",
  AccessRules: "access-rules",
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
  GetCollections() {
    return Env.PAYLOAD_PUBLIC_SLUGS_COLLECTIONS || "collections";
  },
};

export { Slugs };
