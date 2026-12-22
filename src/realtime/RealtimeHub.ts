import type { Audience } from "./Credentials";

/** Result of a read through Mzinga's own REST pipeline (in process, never over the network). */
export type ReadResult = { status: number; body: any };
export type Reader = (
  path: string,
  headers: Record<string, string>,
) => Promise<ReadResult>;

export type Change = {
  collection: string;
  id: string;
  operation: "insert" | "update" | "replace" | "delete";
  /** When the database applied the change (ms since epoch), if known. */
  at?: number;
  /** The document's new `updatedAt` (ms since epoch), when the change event carries it. */
  version?: number;
  /** Send only to groups that don't have the document yet (a publish date has passed). */
  onlyNew?: boolean;
};

export type SubscribeResult = {
  subscribed: string[];
  refused: { collection: string; reason: string }[];
};

export type HubDeps = {
  read: Reader;
  /** Sends an event to some sockets. */
  emit: (socketIds: string[], event: string, data: unknown) => void;
  /** Collections that exist now (custom entities appear and go at runtime). */
  collectionExists: (slug: string) => boolean;
  /** Whether a collection has drafts: then only published documents are sent. */
  hasDrafts: (slug: string) => boolean;
  /** Collections clients may subscribe to; empty: all. */
  allowList: string[];
  warmupLimit: number;
  visibleCacheSize: number;
  /**
   * Wait after a change arrives before reading it, in ms, so a secondary has applied it
   * (reads use the connection's read preference). Counted from the arrival, so queued
   * changes don't add up their waits.
   */
  readDelayMs?: number;
  /**
   * Whether the database copy the clients' reads reach has the change yet. When it hasn't,
   * the hub waits `readDelayMs` and asks again, at most `FRESHNESS_RETRIES` times, then
   * reads anyway.
   */
  isCurrent?: (change: Change) => Promise<boolean>;
  /**
   * When the changed document becomes visible by time passing (its publish date), in ms since
   * epoch; undefined when that isn't in the future or the collection has no publish date.
   */
  publishAt?: (change: Change) => Promise<number | undefined>;
  /** Documents of a collection whose publish date is in the future. */
  pendingPublishes?: (
    collection: string,
  ) => Promise<{ id: string; at: number }[]>;
  log?: { warn: (msg: string) => void; debug?: (msg: string) => void };
};

/** Extra checks, each `readDelayMs` apart, when the replica doesn't have a change yet. */
export const FRESHNESS_RETRIES = 2;
/** After a publish date, wait this long before reading, so `publishDate < now` holds. */
export const PUBLISH_MARGIN_MS = 1000;
/** Longest timer; later publish dates are checked again after this. */
export const MAX_TIMER_MS = 24 * 60 * 60 * 1000;
/** Most publish dates waited for at once. */
export const MAX_SCHEDULED = 10_000;

const waitUntil = (due: number): Promise<void> => {
  const wait = due - Date.now();
  return wait > 0
    ? new Promise((resolve) => setTimeout(resolve, wait))
    : Promise.resolve();
};

/** Insertion-ordered set with a size bound: the oldest IDs are forgotten first. */
class BoundedSet {
  private readonly items = new Set<string>();
  constructor(private readonly max: number) {}
  add(id: string): void {
    this.items.delete(id);
    this.items.add(id);
    while (this.items.size > this.max) {
      this.items.delete(this.items.values().next().value as string);
    }
  }
  has(id: string): boolean {
    return this.items.has(id);
  }
  delete(id: string): boolean {
    return this.items.delete(id);
  }
}

type SocketState = {
  id: string;
  audience: Audience;
  locale?: string;
  collections: Set<string>;
};

/**
 * Sockets with the same credential and locale form a group: each change is read once per
 * group, with the group's credential, through the same pipeline as the frontend API. What
 * the read returns is what the group gets (RT1): access rules, field access, hooks,
 * localization and, for collections with drafts, published versions only.
 *
 * A group gets a delete only for a document it could see, so deletes don't reveal the IDs
 * of documents it couldn't read. "Could see" is what this process knows: documents sent to
 * the group, and the newest ones read when it subscribed (`warmupLimit`).
 */
export class RealtimeHub {
  private readonly sockets = new Map<string, SocketState>();
  /** collection → group key → group */
  private readonly groups = new Map<
    string,
    Map<
      string,
      {
        audience: Audience;
        locale?: string;
        sockets: Set<string>;
        visible: BoundedSet;
      }
    >
  >();
  /** One change at a time per collection, so clients see a document's changes in order. */
  private readonly queues = new Map<string, Promise<void>>();
  /** `collection/id` → timer for the document's publish date. */
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  private stopped = false;

  constructor(private readonly deps: HubDeps) {}

  /** Cancels the publish date timers. */
  Stop(): void {
    this.stopped = true;
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
  }

  /** Number of documents waiting for their publish date. */
  ScheduledCount(): number {
    return this.timers.size;
  }

  /**
   * A document that becomes visible only when its publish date passes has no change event
   * then: read it again just after that date, for the groups that don't have it yet.
   */
  SchedulePublish(collection: string, id: string, at: number): void {
    const key = `${collection}/${id}`;
    const existing = this.timers.get(key);
    if (existing) clearTimeout(existing);
    this.timers.delete(key);
    const wait = at + PUBLISH_MARGIN_MS - Date.now();
    if (this.stopped || wait <= 0) return;
    if (this.timers.size >= MAX_SCHEDULED) {
      this.deps.log?.warn(
        `[REALTIME] ${key}: ${MAX_SCHEDULED} publish dates already scheduled, this one won't be announced`,
      );
      return;
    }
    const timer = setTimeout(
      () => {
        this.timers.delete(key);
        if (wait > MAX_TIMER_MS) this.SchedulePublish(collection, id, at);
        else
          void this.OnChange({
            collection,
            id,
            operation: "update",
            onlyNew: true,
          });
      },
      Math.min(wait, MAX_TIMER_MS),
    );
    timer.unref?.();
    this.timers.set(key, timer);
  }

  private async afterDispatch(change: Change): Promise<void> {
    const key = `${change.collection}/${change.id}`;
    if (change.operation === "delete") {
      const timer = this.timers.get(key);
      if (timer) clearTimeout(timer);
      this.timers.delete(key);
      return;
    }
    if (!this.deps.publishAt) return;
    let at: number | undefined;
    try {
      at = await this.deps.publishAt(change);
    } catch {
      return;
    }
    if (at !== undefined)
      this.SchedulePublish(change.collection, change.id, at);
    else if (!change.onlyNew) {
      const timer = this.timers.get(key);
      if (timer) clearTimeout(timer);
      this.timers.delete(key);
    }
  }

  private async loadPending(collection: string): Promise<void> {
    if (!this.deps.pendingPublishes) return;
    try {
      for (const { id, at } of await this.deps.pendingPublishes(collection))
        this.SchedulePublish(collection, id, at);
    } catch (error) {
      this.deps.log?.warn(
        `[REALTIME] ${collection}: publish dates not loaded (${(error as Error)?.message || error})`,
      );
    }
  }

  static GroupKey(audience: Audience, locale?: string): string {
    return `${audience.key}|${locale || ""}`;
  }

  AddSocket(id: string, audience: Audience, locale?: string): void {
    this.sockets.set(id, { id, audience, locale, collections: new Set() });
  }

  RemoveSocket(id: string): void {
    const state = this.sockets.get(id);
    if (!state) return;
    for (const collection of state.collections) this.leave(state, collection);
    this.sockets.delete(id);
  }

  /** Socket IDs per audience key, for the credential re-check. */
  AudiencesInUse(): Map<string, { audience: Audience; socketIds: string[] }> {
    const result = new Map<
      string,
      { audience: Audience; socketIds: string[] }
    >();
    for (const state of this.sockets.values()) {
      const entry = result.get(state.audience.key) || {
        audience: state.audience,
        socketIds: [],
      };
      entry.socketIds.push(state.id);
      result.set(state.audience.key, entry);
    }
    return result;
  }

  /** Collections with at least one subscriber. */
  SubscribedCollections(): string[] {
    return [...this.groups.keys()];
  }

  async Subscribe(
    socketId: string,
    collections: unknown,
  ): Promise<SubscribeResult> {
    const result: SubscribeResult = { subscribed: [], refused: [] };
    const state = this.sockets.get(socketId);
    if (!state) return result;
    const requested = Array.isArray(collections) ? collections : [collections];
    for (const raw of requested) {
      const collection = typeof raw === "string" ? raw.trim() : "";
      if (!collection) continue;
      if (state.collections.has(collection)) {
        result.subscribed.push(collection);
        continue;
      }
      const refusal = await this.join(state, collection);
      if (refusal) result.refused.push({ collection, reason: refusal });
      else result.subscribed.push(collection);
    }
    return result;
  }

  Unsubscribe(socketId: string, collections: unknown): string[] {
    const state = this.sockets.get(socketId);
    if (!state) return [];
    const requested = (
      Array.isArray(collections) ? collections : [collections]
    ).filter((c): c is string => typeof c === "string");
    const left: string[] = [];
    for (const collection of requested) {
      if (state.collections.has(collection)) {
        this.leave(state, collection);
        left.push(collection);
      }
    }
    return left;
  }

  /** Queues a change; resolves when it has been sent. */
  OnChange(change: Change): Promise<void> {
    const due = Date.now() + (this.deps.readDelayMs || 0);
    const previous = this.queues.get(change.collection) || Promise.resolve();
    const next = previous
      .then(() => waitUntil(due))
      .then(() => this.awaitCurrent(change))
      .then(() => this.dispatch(change))
      .then(() => this.afterDispatch(change))
      .catch((error) =>
        this.deps.log?.warn(
          `[REALTIME] ${change.collection}/${change.id}: ${(error as Error)?.message || error}`,
        ),
      );
    this.queues.set(change.collection, next);
    void next.finally(() => {
      if (this.queues.get(change.collection) === next)
        this.queues.delete(change.collection);
    });
    return next;
  }

  /** Waits while the copy the reads reach doesn't have the change yet (lagging secondary). */
  private async awaitCurrent(change: Change): Promise<void> {
    const { isCurrent, readDelayMs } = this.deps;
    if (!isCurrent || !readDelayMs) return;
    for (let attempt = 0; attempt <= FRESHNESS_RETRIES; attempt++) {
      let current: boolean;
      try {
        current = await isCurrent(change);
      } catch {
        current = true;
      }
      if (current) return;
      if (attempt < FRESHNESS_RETRIES)
        await waitUntil(Date.now() + readDelayMs);
    }
    this.deps.log?.warn(
      `[REALTIME] ${change.collection}/${change.id}: the replica still doesn't have the change after ${FRESHNESS_RETRIES} retries, reading anyway`,
    );
  }

  private async join(
    state: SocketState,
    collection: string,
  ): Promise<string | null> {
    const { allowList } = this.deps;
    if (allowList.length && !allowList.includes(collection))
      return "not available";
    if (!this.deps.collectionExists(collection)) return "not found";
    const key = RealtimeHub.GroupKey(state.audience, state.locale);
    const byGroup = this.groups.get(collection);
    const existing = byGroup?.get(key);
    if (!existing) {
      // The newest documents this audience can see: the access check and the start of the
      // set that decides who gets a delete.
      const res = await this.deps.read(
        this.listPath(collection, state.locale, {
          limit: this.deps.warmupLimit,
          depth: 0,
          sort: "-updatedAt",
        }),
        state.audience.headers,
      );
      if (res.status === 401 || res.status === 403) return "forbidden";
      if (res.status !== 200) return `unavailable (${res.status})`;
      const visible = new BoundedSet(this.deps.visibleCacheSize);
      for (const doc of res.body?.docs || [])
        if (doc?.id) visible.add(String(doc.id));
      const groups = byGroup || new Map();
      // Another socket of the same group may have joined while this read ran.
      const raced = groups.get(key);
      if (raced) raced.sockets.add(state.id);
      else
        groups.set(key, {
          audience: state.audience,
          locale: state.locale,
          sockets: new Set([state.id]),
          visible,
        });
      this.groups.set(collection, groups);
      if (!byGroup) void this.loadPending(collection);
    } else {
      existing.sockets.add(state.id);
    }
    state.collections.add(collection);
    return null;
  }

  private leave(state: SocketState, collection: string): void {
    state.collections.delete(collection);
    const byGroup = this.groups.get(collection);
    const key = RealtimeHub.GroupKey(state.audience, state.locale);
    const group = byGroup?.get(key);
    if (!group) return;
    group.sockets.delete(state.id);
    if (!group.sockets.size) byGroup.delete(key);
    if (!byGroup.size) this.groups.delete(collection);
  }

  private listPath(
    collection: string,
    locale: string | undefined,
    query: Record<string, string | number>,
    id?: string,
  ): string {
    const params = new URLSearchParams();
    for (const [name, value] of Object.entries(query))
      params.set(name, String(value));
    if (id) params.set("where[id][equals]", id);
    if (this.deps.hasDrafts(collection))
      params.set("where[_status][equals]", "published");
    if (locale) params.set("locale", locale);
    return `/api/${encodeURIComponent(collection)}?${params.toString()}`;
  }

  private async dispatch(change: Change): Promise<void> {
    const byGroup = this.groups.get(change.collection);
    if (!byGroup?.size) return;
    const deleteEvent = `${change.collection}:delete`;
    await Promise.all(
      [...byGroup.values()].map(async (group) => {
        const sockets = [...group.sockets];
        if (!sockets.length) return;
        if (change.onlyNew && group.visible.has(change.id)) return;
        if (change.operation === "delete") {
          if (group.visible.delete(change.id)) {
            this.deps.emit(sockets, deleteEvent, { id: change.id });
          }
          return;
        }
        const res = await this.deps.read(
          this.listPath(
            change.collection,
            group.locale,
            { limit: 1, depth: 1 },
            change.id,
          ),
          group.audience.headers,
        );
        const doc = res.status === 200 ? res.body?.docs?.[0] : undefined;
        if (doc) {
          group.visible.add(change.id);
          this.deps.emit(sockets, change.collection, doc);
        } else if (
          res.status === 200 ||
          res.status === 401 ||
          res.status === 403 ||
          res.status === 404
        ) {
          // Not visible (any more): those who saw it remove it.
          if (group.visible.delete(change.id)) {
            this.deps.emit(sockets, deleteEvent, { id: change.id });
          }
        } else {
          this.deps.log?.warn(
            `[REALTIME] ${change.collection}/${change.id}: read answered ${res.status}, nothing sent`,
          );
        }
      }),
    );
  }
}
