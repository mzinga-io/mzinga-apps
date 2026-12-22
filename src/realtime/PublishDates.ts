import type { Payload } from "mzinga";
import type { Change } from "./RealtimeHub";

/** The field the frontend access rules compare with now (`AccessUtils.GetPublishDateWhere`). */
export const PUBLISH_DATE_FIELD = "publishDate";
/** Most future publish dates loaded per collection when it gets its first subscriber. */
export const PENDING_LIMIT = 1000;

export const FutureTime = (
  value: unknown,
  now = Date.now(),
): number | undefined => {
  if (value === undefined || value === null) return undefined;
  const time = new Date(value as string).getTime();
  return Number.isNaN(time) || time <= now ? undefined : time;
};

const hasPublishDate = (payload: Payload, slug: string): boolean =>
  Boolean(
    (payload.collections?.[slug]?.config?.fields || []).some(
      (field: any) => field?.name === PUBLISH_DATE_FIELD,
    ),
  );

/** Publish dates read from the collection's model, on the same connection as the reads. */
export const ModelPublishDates = (payload: Payload) => {
  const model = (slug: string) =>
    hasPublishDate(payload, slug)
      ? (payload.db as any)?.collections?.[slug]
      : undefined;
  return {
    publishAt: async (change: Change): Promise<number | undefined> => {
      const found = model(change.collection);
      if (!found?.findOne) return undefined;
      const doc = await found
        .findOne({ _id: change.id }, { [PUBLISH_DATE_FIELD]: 1 })
        .lean();
      return FutureTime(doc?.[PUBLISH_DATE_FIELD]);
    },
    pendingPublishes: async (
      collection: string,
    ): Promise<{ id: string; at: number }[]> => {
      const found = model(collection);
      if (!found?.find) return [];
      const docs = await found
        .find(
          { [PUBLISH_DATE_FIELD]: { $gt: new Date() } },
          { [PUBLISH_DATE_FIELD]: 1 },
        )
        .sort({ [PUBLISH_DATE_FIELD]: 1 })
        .limit(PENDING_LIMIT)
        .lean();
      const pending: { id: string; at: number }[] = [];
      for (const doc of docs || []) {
        const at = FutureTime(doc?.[PUBLISH_DATE_FIELD]);
        if (at !== undefined) pending.push({ id: String(doc._id), at });
      }
      return pending;
    },
  };
};
