import { NextRun } from "./CronSchedule";
import { MZingaLogger } from "../utils/MZingaLogger";

export type ScheduledTaskRecord = {
  _id: unknown;
  name?: string;
  schedule?: string | null;
  timezone?: string | null;
  enabled?: boolean | null;
  nextRunAt?: Date | null;
};

export interface ScheduledTaskStore {
  /** Enabled tasks whose nextRunAt is due or missing, oldest first. */
  FindDue(now: Date, limit: number): Promise<ScheduledTaskRecord[]>;
  /**
   * Moves nextRunAt from `expected` to `next` only if nobody else did it
   * first. True for the one caller that wins the slot.
   */
  Claim(id: unknown, expected: Date | null, next: Date): Promise<boolean>;
}

/** Writes lastExecution through the Local API, so the usual hooks fire. */
export type FireTask = (id: unknown, slot: Date) => Promise<void>;

export type SchedulerOptions = {
  intervalMs: number;
  now?: () => Date;
};

/** Tasks handled per round, so a stop is never delayed long. */
const BATCH_SIZE = 100;
/** A stored schedule that can't be parsed is retried this much later. */
const INVALID_SCHEDULE_RETRY_MS = 60 * 60 * 1000;

/**
 * Scheduled tasks level 1 (ST1, ST2): every interval, each due task moves
 * its nextRunAt to the next future slot with a compare-and-set, and the
 * pod that wins writes lastExecution = the slot time. Any number of pods
 * can run the loop; each slot fires once. Missed slots (downtime) fire
 * once, then the task jumps to the next future slot. Tasks without
 * nextRunAt (created before 1.0) are scheduled without firing.
 */
export class TaskScheduler {
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<void> | null = null;
  private stopped = true;
  private readonly now: () => Date;

  constructor(
    private readonly store: ScheduledTaskStore,
    private readonly fire: FireTask,
    private readonly options: SchedulerOptions,
  ) {
    this.now = options.now || (() => new Date());
  }

  Start() {
    if (!this.stopped) {
      return;
    }
    this.stopped = false;
    this.schedule(0);
  }

  async Stop() {
    this.stopped = true;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    await this.running;
  }

  /** One pass over the due tasks. Returns the number of tasks fired. */
  async Tick(): Promise<number> {
    let fired = 0;
    // Each round moves the tasks it sees past `now`, so the loop ends.
    for (let round = 0; round < 10 && !this.stopped; round++) {
      const now = this.now();
      const due = await this.store.FindDue(now, BATCH_SIZE);
      for (const task of due) {
        if (this.stopped) {
          break;
        }
        fired += (await this.handle(task, now)) ? 1 : 0;
      }
      if (due.length < BATCH_SIZE) {
        break;
      }
    }
    return fired;
  }

  private async handle(task: ScheduledTaskRecord, now: Date): Promise<boolean> {
    const expected = task.nextRunAt || null;
    let next: Date;
    try {
      next = NextRun(task.schedule, task.timezone, now);
    } catch (error) {
      MZingaLogger.Instance?.warn(
        `[SCHEDULER] Task "${task.name ?? task._id}" has an invalid schedule "${task.schedule}" (${(error as Error).message}); retrying in an hour`,
      );
      await this.store.Claim(
        task._id,
        expected,
        new Date(now.getTime() + INVALID_SCHEDULE_RETRY_MS),
      );
      return false;
    }
    if (!(await this.store.Claim(task._id, expected, next))) {
      return false; // another pod took this slot
    }
    if (!expected) {
      return false; // first schedule: nothing was due yet
    }
    try {
      await this.fire(task._id, expected);
      return true;
    } catch (error) {
      // At most once, as with the CronJob: the slot is not retried.
      MZingaLogger.Instance?.error(
        `[SCHEDULER] Task "${task.name ?? task._id}" could not fire for ${expected.toISOString()}: ${error}`,
      );
      return false;
    }
  }

  private schedule(delayMs: number) {
    if (this.stopped) {
      return;
    }
    this.timer = setTimeout(() => {
      this.timer = null;
      this.running = this.Tick()
        .then(() => undefined)
        .catch((error) => {
          MZingaLogger.Instance?.error(`[SCHEDULER] Round failed: ${error}`);
        })
        .finally(() => {
          this.running = null;
          this.schedule(this.options.intervalMs);
        });
    }, delayMs);
    this.timer.unref?.();
  }
}

export const SCHEDULER_ENABLED_ENV = "SCHEDULER_ENABLED";
export const SCHEDULER_INTERVAL_ENV = "SCHEDULER_INTERVAL_MS";
export const DEFAULT_SCHEDULER_INTERVAL_MS = 60_000;

export function IsSchedulerEnabled(env: NodeJS.ProcessEnv): boolean {
  const value = (env[SCHEDULER_ENABLED_ENV] || "").trim().toLowerCase();
  return value !== "false" && value !== "0";
}

export function SchedulerInterval(env: NodeJS.ProcessEnv): number {
  const value = Number(env[SCHEDULER_INTERVAL_ENV]);
  return Number.isFinite(value) && value >= 1000
    ? value
    : DEFAULT_SCHEDULER_INTERVAL_MS;
}
