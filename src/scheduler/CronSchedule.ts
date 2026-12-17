import { CronExpressionParser } from "cron-parser";

/** Today's CronJob fired every task every 5 minutes: existing entries keep it. */
export const DEFAULT_SCHEDULE = "*/5 * * * *";
export const DEFAULT_TIMEZONE = "UTC";

export function IsValidTimezone(timezone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: timezone });
    return true;
  } catch {
    return false;
  }
}

/**
 * True, or the reason the schedule is refused. Five fields only (minute
 * precision): the loop doesn't run more than once a minute.
 */
export function ValidateSchedule(
  schedule: unknown,
  timezone: unknown = DEFAULT_TIMEZONE,
): true | string {
  if (typeof schedule !== "string" || !schedule.trim()) {
    return "A cron schedule is required, e.g. */5 * * * *";
  }
  if (schedule.trim().split(/\s+/).length !== 5) {
    return "Use a cron expression with 5 fields: minute hour day-of-month month day-of-week";
  }
  const tz = typeof timezone === "string" && timezone ? timezone : DEFAULT_TIMEZONE;
  if (!IsValidTimezone(tz)) {
    return `Unknown time zone "${tz}": use an IANA name such as Europe/Rome`;
  }
  try {
    CronExpressionParser.parse(schedule.trim(), { tz, strict: false });
    return true;
  } catch (error) {
    return `Invalid cron schedule: ${(error as Error).message}`;
  }
}

export function ValidateTimezone(timezone: unknown): true | string {
  if (timezone === undefined || timezone === null || timezone === "") {
    return true;
  }
  return typeof timezone === "string" && IsValidTimezone(timezone)
    ? true
    : `Unknown time zone "${timezone}": use an IANA name such as Europe/Rome`;
}

/** The first slot strictly after `after`. Throws on an invalid schedule. */
export function NextRun(
  schedule: string | null | undefined,
  timezone: string | null | undefined,
  after: Date,
): Date {
  return CronExpressionParser.parse((schedule || DEFAULT_SCHEDULE).trim(), {
    currentDate: after,
    tz: timezone || DEFAULT_TIMEZONE,
  })
    .next()
    .toDate();
}
