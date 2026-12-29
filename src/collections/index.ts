import AccessRules from "./AccessRules";
import Admin from "./Admin";
import ApiClients from "./ApiClients";
import AlertTypes from "./AlertTypes";
import Alerts from "./Alerts";
import Collections from "./Collections";
import Communications from "./Communications";
import CustomEntities from "./CustomEntities";
import Files from "./Files";
import McpAssistants from "./McpAssistants";
import Media from "./Media";
import MediaGalleries from "./MediaGalleries";
import PipelineCredentials from "./PipelineCredentials";
import Pipelines from "./Pipelines";
import Roles from "./Roles";
import Owners from "./Owners";
import ScheduledTasks from "./ScheduledTasks";
import Stories from "./Stories";
import Tags from "./Tags";
import Users from "./Users";
import Videos from "./Videos";
import { ConfigLoader } from "../configs/ConfigLoader";
import { ArePipelinesEnabled } from "../pipelines/PipelineModel";
import { McpSettings } from "../mcp/McpSettings";
const collections = [
  Users,
  Roles,
  // After Users: its key strategy then runs before the users' strategies.
  ApiClients,
  AccessRules,
  Stories,
  Tags,
  Media,
  AlertTypes,
  Alerts,
  Files,
  Videos,
  MediaGalleries,
  Collections,
  CustomEntities,
  Communications,
  Owners.Organizations,
  Owners.Projects,
  Owners.Environments,
  Owners.Assets,
  Admin.DBIndexes,
  Admin.EventSubscriptions,
  Admin.AuditLog,
  ScheduledTasks.ScheduledTasks,
  ...(McpSettings.IsEnabled(ConfigLoader.LoadEnv()) ? [McpAssistants] : []),
  // Off: not registered at all, so the slug stays free for custom entities.
  ...(ArePipelinesEnabled(ConfigLoader.LoadEnv())
    ? [Pipelines, PipelineCredentials]
    : []),
];
export { collections };
