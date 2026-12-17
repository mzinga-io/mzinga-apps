import type { Payload } from "mzinga";
import { SCHEDULED_TASKS_SLUG } from "./SchedulerConstants";
import { MZingaLogger } from "../utils/MZingaLogger";
import {
  IsSchedulerEnabled,
  SchedulerInterval,
  ScheduledTaskRecord,
  ScheduledTaskStore,
  TaskScheduler,
} from "./TaskScheduler";

/** Store on the scheduled-tasks MongoDB collection (no hooks: claims only). */
export function MongoScheduledTaskStore(payload: Payload): ScheduledTaskStore {
  const collection = () =>
    (payload.db as any).collections[SCHEDULED_TASKS_SLUG].collection;
  return {
    async FindDue(now, limit) {
      return (await collection()
        .find(
          {
            enabled: { $ne: false },
            $or: [{ nextRunAt: { $lte: now } }, { nextRunAt: null }],
          },
          {
            projection: {
              name: 1,
              schedule: 1,
              timezone: 1,
              enabled: 1,
              nextRunAt: 1,
            },
          },
        )
        .sort({ nextRunAt: 1 })
        .limit(limit)
        .toArray()) as ScheduledTaskRecord[];
    },
    async Claim(id, expected, next) {
      const result = await collection().updateOne(
        { _id: id, nextRunAt: expected },
        { $set: { nextRunAt: next } },
      );
      return result.matchedCount === 1;
    },
  };
}

/** Null when SCHEDULER_ENABLED is false. Never throws. */
export function StartScheduler(
  payload: Payload,
  env: NodeJS.ProcessEnv,
): TaskScheduler | null {
  if (!IsSchedulerEnabled(env)) {
    MZingaLogger.Instance?.info(
      "[SCHEDULER] Disabled on this pod (SCHEDULER_ENABLED=false)",
    );
    return null;
  }
  const intervalMs = SchedulerInterval(env);
  const scheduler = new TaskScheduler(
    MongoScheduledTaskStore(payload),
    async (id, slot) => {
      await payload.update({
        collection: SCHEDULED_TASKS_SLUG as any,
        id: String(id),
        data: { lastExecution: slot.toISOString() },
        overrideAccess: true,
        context: { scheduler: true },
      });
    },
    { intervalMs },
  );
  scheduler.Start();
  MZingaLogger.Instance?.info(
    `[SCHEDULER] Scheduled tasks loop started (every ${intervalMs / 1000}s)`,
  );
  return scheduler;
}
