import type { Change } from "./RealtimeHub";

type Stream = {
  on(event: "change", listener: (event: any) => void): unknown;
  on(event: "error" | "close", listener: (error?: unknown) => void): unknown;
  close(): Promise<unknown> | unknown;
};

export type ChangeFeedDeps = {
  /** Opens a database-level change stream (mongoose `connection.watch`). */
  watch: (pipeline: object[], options: object) => Stream;
  /** The collection slug for a MongoDB collection name, or undefined (versions, internal). */
  slugOf: (collectionName: string) => string | undefined;
  /** Whether anyone is subscribed to a collection now: other changes are skipped early. */
  wanted: (slug: string) => boolean;
  onChange: (change: Change) => void;
  log?: { info: (msg: string) => void; warn: (msg: string) => void };
  /** Wait before reopening after an error, in ms. */
  retryMs?: number;
};

const OPERATIONS = ["insert", "update", "replace", "delete"];

/**
 * Committed writes of the whole database, from a MongoDB change stream (Mzinga requires a
 * replica set). Only the document key is used: what clients get is read back through the
 * access rules. Every real-time process opens its own stream, so each one sees every change.
 * After an error the stream reopens from the last resume token.
 */
export class ChangeFeed {
  private stream: Stream | null = null;
  private resumeToken: unknown = null;
  private stopped = false;
  private open = false;
  private retry: NodeJS.Timeout | null = null;

  constructor(private readonly deps: ChangeFeedDeps) {}

  IsOpen(): boolean {
    return this.open;
  }

  Start(): void {
    this.stopped = false;
    this.connect();
  }

  async Stop(): Promise<void> {
    this.stopped = true;
    if (this.retry) clearTimeout(this.retry);
    this.open = false;
    const stream = this.stream;
    this.stream = null;
    await stream?.close();
  }

  private connect(): void {
    if (this.stopped) return;
    const pipeline = [{ $match: { operationType: { $in: OPERATIONS } } }];
    const options = this.resumeToken ? { resumeAfter: this.resumeToken } : {};
    let stream: Stream;
    try {
      stream = this.deps.watch(pipeline, options);
    } catch (error) {
      this.fail(error);
      return;
    }
    this.stream = stream;
    this.open = true;
    stream.on("change", (event: any) => {
      this.resumeToken = event?._id ?? this.resumeToken;
      const change = ChangeFeed.ToChange(event, this.deps.slugOf);
      if (change && this.deps.wanted(change.collection))
        this.deps.onChange(change);
    });
    stream.on("error", (error) => this.fail(error));
    stream.on("close", () => {
      if (this.stream === stream) this.fail(new Error("change stream closed"));
    });
  }

  private fail(error: unknown): void {
    this.open = false;
    const stream = this.stream;
    this.stream = null;
    void Promise.resolve(stream?.close()).catch(() => undefined);
    if (this.stopped) return;
    // History lost or fatal: the token can't be resumed from, start from now.
    const code = (error as { code?: number })?.code;
    if (code === 280 || code === 286) this.resumeToken = null;
    this.deps.log?.warn(
      `[REALTIME] Change stream interrupted (${(error as Error)?.message || error}), reopening`,
    );
    if (this.retry) clearTimeout(this.retry);
    this.retry = setTimeout(() => {
      this.retry = null;
      this.connect();
    }, this.deps.retryMs ?? 2000);
    this.retry.unref?.();
  }

  static ToChange(
    event: any,
    slugOf: (name: string) => string | undefined,
  ): Change | null {
    if (!event || !OPERATIONS.includes(event.operationType)) return null;
    const collectionName = event.ns?.coll;
    const rawId = event.documentKey?._id;
    if (!collectionName || rawId === undefined || rawId === null) return null;
    const slug = slugOf(collectionName);
    if (!slug) return null;
    return {
      collection: slug,
      id: String(rawId),
      operation: event.operationType,
      at: ChangeFeed.TimeOf(event),
      version: ChangeFeed.VersionOf(event),
    };
  }

  /**
   * The document's new `updatedAt`: in the updated fields of an update, in the full document
   * of an insert or a replace (always included for those).
   */
  static VersionOf(event: any): number | undefined {
    const value =
      event?.operationType === "update"
        ? event?.updateDescription?.updatedFields?.updatedAt
        : event?.fullDocument?.updatedAt;
    if (value === undefined || value === null) return undefined;
    const time = new Date(value).getTime();
    return Number.isNaN(time) ? undefined : time;
  }

  /**
   * When the database applied the change: `wallTime` (MongoDB 6.0 and later), else the
   * cluster time's seconds.
   */
  static TimeOf(event: any): number | undefined {
    const wall = event?.wallTime;
    if (wall instanceof Date && !Number.isNaN(wall.getTime()))
      return wall.getTime();
    const seconds =
      event?.clusterTime?.getHighBits?.() ?? event?.clusterTime?.high;
    return typeof seconds === "number" && seconds > 0
      ? seconds * 1000
      : undefined;
  }
}
