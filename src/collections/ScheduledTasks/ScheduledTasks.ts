import { CollectionBeforeChangeHook, CollectionConfig } from "mzinga/types";
import { AccessUtils } from "../../utils";
import { Slugs } from "../Slugs";
import { NameField } from "../../fields";
import {
  DEFAULT_SCHEDULE,
  DEFAULT_TIMEZONE,
  NextRun,
  ValidateSchedule,
  ValidateTimezone,
} from "../../scheduler/CronSchedule";
import { HelpField, HelpInList } from "../../components/HelpLink";

const access = new AccessUtils();

const dateAdmin = {
  date: {
    pickerAppearance: "dayAndTime" as const,
    displayFormat: "yyyy-MM-dd HH:mm",
    timeIntervals: 1,
    timeFormat: "HH:mm",
  },
};

/**
 * nextRunAt follows the schedule: set on create, and again when the schedule,
 * the time zone or `enabled` changes (or it's missing). The loop's own update
 * of lastExecution changes none of them, so the slot it claimed stays.
 */
export const SetNextRun: CollectionBeforeChangeHook = ({
  data,
  originalDoc,
  operation,
}) => {
  const merged = { ...(originalDoc || {}), ...data };
  const schedule = merged.schedule || DEFAULT_SCHEDULE;
  const timezone = merged.timezone || DEFAULT_TIMEZONE;
  const enabled = merged.enabled !== false;
  const changed =
    operation === "create" ||
    !originalDoc?.nextRunAt ||
    schedule !== (originalDoc?.schedule || DEFAULT_SCHEDULE) ||
    timezone !== (originalDoc?.timezone || DEFAULT_TIMEZONE) ||
    enabled !== (originalDoc?.enabled !== false);
  // Collection beforeChange hooks run before field validation: leave an
  // invalid schedule or time zone to the field validators (400).
  if (changed && enabled && ValidateSchedule(schedule, timezone) === true) {
    data.nextRunAt = NextRun(schedule, timezone, new Date()).toISOString();
  }
  return data;
};

const ScheduledTasks: CollectionConfig = {
  slug: Slugs.ScheduledTasks,
  access: {
    ...access.GetIsAdminOnly(),
  },
  admin: {
    components: { BeforeListTable: [HelpInList("scheduled-tasks")] },
    useAsTitle: NameField.Name,
    defaultColumns: [
      NameField.Name,
      "schedule",
      "enabled",
      "nextRunAt",
      "lastExecution",
    ],
    group: "Admin",
    description:
      "Each enabled task updates its Last Execution Time on its cron schedule; subscribe to that change (HOOKSURL_SCHEDULED-TASKS_FIELD_LASTEXECUTION_AFTERCHANGE or an event subscription) to act on it.",
  },
  hooks: {
    beforeChange: [SetNextRun],
  },
  fields: [
    HelpField("scheduled-tasks"),
    NameField.Get(),
    {
      name: "schedule",
      type: "text",
      label: "Schedule (cron)",
      defaultValue: DEFAULT_SCHEDULE,
      required: true,
      // An invalid time zone is reported on its own field.
      validate: (value, { data }) => {
        const timezone = (data as any)?.timezone;
        return ValidateSchedule(
          value,
          ValidateTimezone(timezone) === true ? timezone : DEFAULT_TIMEZONE,
        );
      },
      admin: {
        description:
          "Five fields: minute hour day-of-month month day-of-week, e.g. 0 2 * * * for 02:00 every day.",
      },
    },
    {
      name: "timezone",
      type: "text",
      label: "Time zone",
      defaultValue: DEFAULT_TIMEZONE,
      validate: (value) => ValidateTimezone(value),
      admin: {
        description: "IANA name, e.g. Europe/Rome. Default UTC.",
      },
    },
    {
      name: "enabled",
      type: "checkbox",
      defaultValue: true,
    },
    {
      name: "nextRunAt",
      type: "date",
      label: "Next Run",
      admin: { ...dateAdmin, readOnly: true },
    },
    {
      name: "lastExecution",
      type: "date",
      label: "Last Execution Time",
      admin: {
        ...dateAdmin,
        description:
          "The scheduled time of the last run (the slot, not the moment it fired).",
      },
    },
  ],
};

export default ScheduledTasks;
