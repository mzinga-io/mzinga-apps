import { describe, expect, it } from "@jest/globals";
import {
  NextRun,
  ValidateSchedule,
  ValidateTimezone,
} from "../../../src/scheduler/CronSchedule";
import {
  IsSchedulerEnabled,
  ScheduledTaskRecord,
  ScheduledTaskStore,
  SchedulerInterval,
  TaskScheduler,
} from "../../../src/scheduler/TaskScheduler";
import { SetNextRun } from "../../../src/collections/ScheduledTasks/ScheduledTasks";

class FakeStore implements ScheduledTaskStore {
  constructor(public tasks: ScheduledTaskRecord[]) {}
  async FindDue(now: Date, limit: number) {
    return this.tasks
      .filter(
        (t) =>
          t.enabled !== false &&
          (!t.nextRunAt || t.nextRunAt.getTime() <= now.getTime()),
      )
      .slice(0, limit)
      .map((t) => ({ ...t }));
  }
  async Claim(id: unknown, expected: Date | null, next: Date) {
    const task = this.tasks.find((t) => t._id === id);
    const current = task?.nextRunAt || null;
    if (!task || (current?.getTime() ?? null) !== (expected?.getTime() ?? null)) {
      return false;
    }
    task.nextRunAt = next;
    return true;
  }
}

const at = (iso: string) => new Date(iso);

describe("CronSchedule", () => {
  it("computes the next slot in the task's time zone", () => {
    expect(
      NextRun("0 9 * * *", "Europe/Rome", at("2026-12-17T10:00:00Z")).toISOString(),
    ).toBe("2026-12-18T08:00:00.000Z");
  });

  it("defaults to every 5 minutes in UTC", () => {
    expect(NextRun(undefined, undefined, at("2026-12-17T10:02:30Z")).toISOString()).toBe(
      "2026-12-17T10:05:00.000Z",
    );
  });

  it("accepts 5-field expressions and refuses others", () => {
    expect(ValidateSchedule("*/5 * * * *")).toBe(true);
    expect(ValidateSchedule("0 0 2 * * *")).toMatch(/5 fields/);
    expect(ValidateSchedule("")).toMatch(/required/);
    expect(ValidateSchedule("61 * * * *")).toMatch(/Invalid cron/);
    expect(ValidateSchedule("0 2 * * *", "Mars/Olympus")).toMatch(/time zone/);
  });

  it("validates time zones", () => {
    expect(ValidateTimezone("Europe/Rome")).toBe(true);
    expect(ValidateTimezone(undefined)).toBe(true);
    expect(ValidateTimezone("Nowhere/City")).toMatch(/Unknown time zone/);
  });
});

describe("TaskScheduler", () => {
  const setup = (tasks: ScheduledTaskRecord[], now = "2026-12-17T10:00:30Z") => {
    const store = new FakeStore(tasks);
    const fired: Array<{ id: unknown; slot: string }> = [];
    const scheduler = new TaskScheduler(
      store,
      async (id, slot) => {
        fired.push({ id, slot: slot.toISOString() });
      },
      { intervalMs: 60_000, now: () => at(now) },
    );
    (scheduler as any).stopped = false;
    return { store, fired, scheduler };
  };

  it("fires a due task with its slot time and moves it to the next slot", async () => {
    const { store, fired, scheduler } = setup([
      { _id: "a", name: "a", schedule: "*/5 * * * *", nextRunAt: at("2026-12-17T10:00:00Z") },
    ]);
    expect(await scheduler.Tick()).toBe(1);
    expect(fired).toEqual([{ id: "a", slot: "2026-12-17T10:00:00.000Z" }]);
    expect(store.tasks[0].nextRunAt?.toISOString()).toBe("2026-12-17T10:05:00.000Z");
  });

  it("leaves tasks that aren't due and disabled tasks alone", async () => {
    const { fired, scheduler } = setup([
      { _id: "later", nextRunAt: at("2026-12-17T10:05:00Z") },
      { _id: "off", enabled: false, nextRunAt: at("2026-12-17T09:00:00Z") },
    ]);
    expect(await scheduler.Tick()).toBe(0);
    expect(fired).toEqual([]);
  });

  it("fires missed slots once, then jumps to the next future slot", async () => {
    const { store, fired, scheduler } = setup([
      { _id: "a", schedule: "*/5 * * * *", nextRunAt: at("2026-12-17T06:00:00Z") },
    ]);
    await scheduler.Tick();
    await scheduler.Tick();
    expect(fired).toEqual([{ id: "a", slot: "2026-12-17T06:00:00.000Z" }]);
    expect(store.tasks[0].nextRunAt?.toISOString()).toBe("2026-12-17T10:05:00.000Z");
  });

  it("schedules tasks without nextRunAt (from 1.x) without firing them", async () => {
    const { store, fired, scheduler } = setup([{ _id: "old", name: "old" }]);
    expect(await scheduler.Tick()).toBe(0);
    expect(fired).toEqual([]);
    expect(store.tasks[0].nextRunAt?.toISOString()).toBe("2026-12-17T10:05:00.000Z");
  });

  it("fires each slot once when two pods race", async () => {
    const tasks = [{ _id: "a", nextRunAt: at("2026-12-17T10:00:00Z") }];
    const store = new FakeStore(tasks);
    const fired: unknown[] = [];
    const make = () => {
      const s = new TaskScheduler(store, async (id) => void fired.push(id), {
        intervalMs: 60_000,
        now: () => at("2026-12-17T10:00:30Z"),
      });
      (s as any).stopped = false;
      return s;
    };
    await Promise.all([make().Tick(), make().Tick()]);
    expect(fired).toEqual(["a"]);
  });

  it("pushes a task with an invalid stored schedule an hour later", async () => {
    const { store, fired, scheduler } = setup([
      { _id: "bad", schedule: "nope", nextRunAt: at("2026-12-17T10:00:00Z") },
    ]);
    await scheduler.Tick();
    expect(fired).toEqual([]);
    expect(store.tasks[0].nextRunAt?.toISOString()).toBe("2026-12-17T11:00:30.000Z");
  });

  it("doesn't retry a slot whose update failed", async () => {
    const store = new FakeStore([{ _id: "a", nextRunAt: at("2026-12-17T10:00:00Z") }]);
    const scheduler = new TaskScheduler(
      store,
      async () => {
        throw new Error("boom");
      },
      { intervalMs: 60_000, now: () => at("2026-12-17T10:00:30Z") },
    );
    (scheduler as any).stopped = false;
    expect(await scheduler.Tick()).toBe(0);
    expect(store.tasks[0].nextRunAt?.toISOString()).toBe("2026-12-17T10:05:00.000Z");
  });

  it("reads SCHEDULER_ENABLED and SCHEDULER_INTERVAL_MS", () => {
    expect(IsSchedulerEnabled({})).toBe(true);
    expect(IsSchedulerEnabled({ SCHEDULER_ENABLED: "false" })).toBe(false);
    expect(IsSchedulerEnabled({ SCHEDULER_ENABLED: "0" })).toBe(false);
    expect(SchedulerInterval({})).toBe(60_000);
    expect(SchedulerInterval({ SCHEDULER_INTERVAL_MS: "30000" })).toBe(30_000);
    expect(SchedulerInterval({ SCHEDULER_INTERVAL_MS: "10" })).toBe(60_000);
  });
});

describe("SetNextRun", () => {
  const run = (args: any) => SetNextRun({ ...args, req: {} as any, context: {} } as any);

  it("sets nextRunAt on create", () => {
    const data = run({ data: { schedule: "*/5 * * * *" }, operation: "create" });
    expect(new Date(data.nextRunAt).getTime()).toBeGreaterThan(Date.now());
  });

  it("keeps nextRunAt when only lastExecution changes (the loop's update)", () => {
    const originalDoc = {
      schedule: "*/5 * * * *",
      timezone: "UTC",
      enabled: true,
      nextRunAt: "2026-12-17T10:05:00.000Z",
    };
    const data = run({
      data: { lastExecution: "2026-12-17T10:00:00.000Z" },
      originalDoc,
      operation: "update",
    });
    expect(data.nextRunAt).toBeUndefined();
  });

  it("leaves an invalid time zone to the field validation", () => {
    const data = run({
      data: { schedule: "0 2 * * *", timezone: "Mars/Base" },
      operation: "create",
    });
    expect(data.nextRunAt).toBeUndefined();
  });

  it("recomputes nextRunAt when the schedule changes", () => {
    const data = run({
      data: { schedule: "0 2 * * *" },
      originalDoc: { schedule: "*/5 * * * *", nextRunAt: "2026-12-17T10:05:00.000Z" },
      operation: "update",
    });
    expect(new Date(data.nextRunAt).getUTCMinutes()).toBe(0);
    expect(new Date(data.nextRunAt).getUTCHours()).toBe(2);
  });
});
