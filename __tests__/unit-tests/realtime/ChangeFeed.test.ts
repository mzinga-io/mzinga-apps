import { EventEmitter } from "events";
import { ChangeFeed } from "../../../src/realtime/ChangeFeed";

const slugOf = (name: string) =>
  ({ alerts: "alerts", stories: "stories" })[name];

class FakeStream extends EventEmitter {
  closed = false;
  close() {
    this.closed = true;
  }
}

describe("ChangeFeed", () => {
  it("maps change events to changes and skips versions and unknown collections", () => {
    expect(
      ChangeFeed.ToChange(
        {
          operationType: "update",
          ns: { coll: "alerts" },
          documentKey: { _id: { toString: () => "abc" } },
        },
        slugOf,
      ),
    ).toEqual({ collection: "alerts", id: "abc", operation: "update" });
    expect(
      ChangeFeed.ToChange(
        {
          operationType: "insert",
          ns: { coll: "_stories_versions" },
          documentKey: { _id: "1" },
        },
        slugOf,
      ),
    ).toBeNull();
    expect(
      ChangeFeed.ToChange(
        { operationType: "drop", ns: { coll: "alerts" } },
        slugOf,
      ),
    ).toBeNull();
    expect(
      ChangeFeed.ToChange(
        { operationType: "delete", ns: { coll: "alerts" } },
        slugOf,
      ),
    ).toBeNull();
  });

  it("takes the change time from wallTime, or the cluster time's seconds", () => {
    const wallTime = new Date("2026-12-19T10:00:05.123Z");
    expect(ChangeFeed.TimeOf({ wallTime })).toBe(wallTime.getTime());
    expect(
      ChangeFeed.TimeOf({ clusterTime: { getHighBits: () => 1797674405 } }),
    ).toBe(1797674405000);
    expect(ChangeFeed.TimeOf({})).toBeUndefined();
  });

  it("takes the new updatedAt from the update or the full document", () => {
    const updatedAt = new Date("2026-12-19T10:00:01.500Z");
    expect(
      ChangeFeed.VersionOf({
        operationType: "update",
        updateDescription: { updatedFields: { updatedAt } },
      }),
    ).toBe(updatedAt.getTime());
    expect(
      ChangeFeed.VersionOf({
        operationType: "insert",
        fullDocument: { updatedAt },
      }),
    ).toBe(updatedAt.getTime());
    expect(
      ChangeFeed.VersionOf({
        operationType: "update",
        updateDescription: { updatedFields: {} },
      }),
    ).toBeUndefined();
    expect(ChangeFeed.VersionOf({ operationType: "delete" })).toBeUndefined();
  });

  it("passes on only wanted collections and reopens from the resume token after an error", () => {
    jest.useFakeTimers();
    const streams: { stream: FakeStream; options: any }[] = [];
    const changes: any[] = [];
    const feed = new ChangeFeed({
      watch: (_pipeline, options) => {
        const stream = new FakeStream();
        streams.push({ stream, options });
        return stream;
      },
      slugOf,
      wanted: (slug) => slug === "alerts",
      onChange: (change) => changes.push(change),
      log: { info: () => undefined, warn: () => undefined },
      retryMs: 10,
    });
    feed.Start();
    expect(feed.IsOpen()).toBe(true);
    streams[0].stream.emit("change", {
      _id: "t1",
      operationType: "insert",
      ns: { coll: "alerts" },
      documentKey: { _id: "a" },
    });
    streams[0].stream.emit("change", {
      _id: "t2",
      operationType: "insert",
      ns: { coll: "stories" },
      documentKey: { _id: "s" },
    });
    expect(changes).toEqual([
      { collection: "alerts", id: "a", operation: "insert" },
    ]);

    streams[0].stream.emit("error", new Error("network"));
    expect(feed.IsOpen()).toBe(false);
    expect(streams[0].stream.closed).toBe(true);
    jest.advanceTimersByTime(10);
    expect(streams).toHaveLength(2);
    expect(streams[1].options).toEqual({ resumeAfter: "t2" });

    // History lost: start again from now.
    streams[1].stream.emit(
      "error",
      Object.assign(new Error("lost"), { code: 286 }),
    );
    jest.advanceTimersByTime(10);
    expect(streams[2].options).toEqual({});
    void feed.Stop();
    jest.useRealTimers();
  });
});
