import type { Payload } from "mzinga";
import type { Change } from "./RealtimeHub";

/** Clock difference allowed between the process that wrote and the database. */
const TOLERANCE_MS = 1000;

/**
 * Whether the copy read has the change: its `updatedAt` is at least the one the change wrote
 * (`version`, exact), or, when the event doesn't carry it, within a second of the time the
 * database applied the change (`at`). Without either, or without a timestamp on the
 * document, there is nothing to compare: current.
 */
export const IsCurrent = (
  updatedAt: unknown,
  change: { version?: number; at?: number },
): boolean => {
  if (updatedAt === undefined || updatedAt === null) return true;
  const time = new Date(updatedAt as string).getTime();
  if (Number.isNaN(time)) return true;
  if (change.version !== undefined) return time >= change.version;
  if (change.at !== undefined) return time >= change.at - TOLERANCE_MS;
  return true;
};

/**
 * Checks, with one light read per change (no access rules, only `updatedAt`, same read
 * preference as the clients' reads), whether the database copy the service reads from has
 * the change yet. A missing document means it hasn't arrived. Deletes need no check.
 */
export const ModelFreshness =
  (payload: Payload) =>
  async (change: Change): Promise<boolean> => {
    if (change.operation === "delete") return true;
    if (change.version === undefined && change.at === undefined) return true;
    const model = (payload.db as any)?.collections?.[change.collection];
    if (!model?.findOne) return true;
    try {
      const doc = await model
        .findOne({ _id: change.id }, { updatedAt: 1 })
        .lean();
      if (!doc) return false;
      return IsCurrent(doc.updatedAt, change);
    } catch {
      return true; // e.g. an ID the schema can't cast: let the clients' reads decide
    }
  };
