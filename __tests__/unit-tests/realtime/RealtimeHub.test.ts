import { ANONYMOUS, type Audience } from "../../../src/realtime/Credentials";
import {
  RealtimeHub,
  type HubDeps,
  type ReadResult,
} from "../../../src/realtime/RealtimeHub";

const EDITOR: Audience = {
  key: "t:editor",
  headers: { authorization: "JWT editor" },
  anonymous: false,
};

/** A fake frontend API: documents per collection, visible to anonymous unless private. */
const makeApi = () => {
  const docs = new Map<string, any>();
  const forbiddenForAnonymous = new Set<string>(["users"]);
  const reads: { path: string; headers: Record<string, string> }[] = [];
  const read = async (
    path: string,
    headers: Record<string, string>,
  ): Promise<ReadResult> => {
    reads.push({ path, headers });
    const url = new URL(path, "http://x");
    const collection = decodeURIComponent(url.pathname.split("/")[2]);
    const anonymous = !headers.authorization;
    if (anonymous && forbiddenForAnonymous.has(collection))
      return { status: 403, body: { errors: [] } };
    const id = url.searchParams.get("where[id][equals]");
    const publishedOnly =
      url.searchParams.get("where[_status][equals]") === "published";
    const visible = [...docs.values()].filter(
      (d) =>
        d.collection === collection &&
        (!id || d.id === id) &&
        (!anonymous || !d.isPrivate) &&
        (!publishedOnly || d._status === "published"),
    );
    const shape = (d: any) =>
      Object.fromEntries(Object.entries(d).filter(([k]) => k !== "collection"));
    return { status: 200, body: { docs: visible.map(shape) } };
  };
  return { docs, read, reads };
};

const setup = (overrides: Partial<HubDeps> = {}) => {
  const api = makeApi();
  const sent: { sockets: string[]; event: string; data: any }[] = [];
  const hub = new RealtimeHub({
    read: api.read,
    emit: (sockets, event, data) => sent.push({ sockets, event, data }),
    collectionExists: (slug) => ["alerts", "users", "stories"].includes(slug),
    hasDrafts: (slug) => slug === "stories",
    allowList: [],
    warmupLimit: 100,
    visibleCacheSize: 100,
    ...overrides,
  });
  return { api, sent, hub };
};

describe("RealtimeHub", () => {
  it("refuses unknown collections, collections the audience can't read, and those outside the allow list", async () => {
    const { hub } = setup({ allowList: ["alerts", "users"] });
    hub.AddSocket("a", ANONYMOUS);
    const result = await hub.Subscribe("a", [
      "alerts",
      "users",
      "nope",
      "stories",
    ]);
    expect(result.subscribed).toEqual(["alerts"]);
    expect(result.refused).toEqual([
      { collection: "users", reason: "forbidden" },
      { collection: "nope", reason: "not available" },
      { collection: "stories", reason: "not available" },
    ]);
  });

  it("refuses a collection that doesn't exist and reports a failing read", async () => {
    const { hub } = setup({ read: async () => ({ status: 500, body: {} }) });
    hub.AddSocket("a", ANONYMOUS);
    expect(await hub.Subscribe("a", ["nope", "alerts", "", 7])).toEqual({
      subscribed: [],
      refused: [
        { collection: "nope", reason: "not found" },
        { collection: "alerts", reason: "unavailable (500)" },
      ],
    });
  });

  it("sends each audience what its read returns, one read per group", async () => {
    const { hub, api, sent } = setup();
    hub.AddSocket("a1", ANONYMOUS);
    hub.AddSocket("a2", ANONYMOUS);
    hub.AddSocket("e1", EDITOR);
    for (const s of ["a1", "a2", "e1"]) await hub.Subscribe(s, "alerts");
    api.docs.set("p", {
      collection: "alerts",
      id: "p",
      title: "private",
      isPrivate: true,
    });
    api.reads.length = 0;
    await hub.OnChange({ collection: "alerts", id: "p", operation: "insert" });
    expect(api.reads).toHaveLength(2); // anonymous group, editor group
    expect(sent).toEqual([
      {
        sockets: ["e1"],
        event: "alerts",
        data: { id: "p", title: "private", isPrivate: true },
      },
    ]);

    sent.length = 0;
    api.docs.set("q", { collection: "alerts", id: "q", title: "public" });
    await hub.OnChange({ collection: "alerts", id: "q", operation: "insert" });
    expect(sent.map((s) => s.sockets.sort())).toEqual(
      expect.arrayContaining([["a1", "a2"], ["e1"]]),
    );
  });

  it("sends a delete only to audiences that could see the document", async () => {
    const { hub, api, sent } = setup();
    api.docs.set("old", {
      collection: "alerts",
      id: "old",
      title: "visible before subscribing",
    });
    hub.AddSocket("a", ANONYMOUS);
    hub.AddSocket("e", EDITOR);
    await hub.Subscribe("a", "alerts");
    await hub.Subscribe("e", "alerts");

    // Known from the warm-up read: both get the delete.
    api.docs.delete("old");
    await hub.OnChange({
      collection: "alerts",
      id: "old",
      operation: "delete",
    });
    expect(sent).toEqual(
      expect.arrayContaining([
        { sockets: ["a"], event: "alerts:delete", data: { id: "old" } },
        { sockets: ["e"], event: "alerts:delete", data: { id: "old" } },
      ]),
    );

    // A private document anonymous never saw: only the editor learns of its deletion.
    sent.length = 0;
    api.docs.set("p", { collection: "alerts", id: "p", isPrivate: true });
    await hub.OnChange({ collection: "alerts", id: "p", operation: "insert" });
    sent.length = 0;
    api.docs.delete("p");
    await hub.OnChange({ collection: "alerts", id: "p", operation: "delete" });
    expect(sent).toEqual([
      { sockets: ["e"], event: "alerts:delete", data: { id: "p" } },
    ]);
  });

  it("turns a document that stops being visible into a delete for those who saw it", async () => {
    const { hub, api, sent } = setup();
    hub.AddSocket("a", ANONYMOUS);
    await hub.Subscribe("a", "alerts");
    api.docs.set("x", { collection: "alerts", id: "x" });
    await hub.OnChange({ collection: "alerts", id: "x", operation: "insert" });
    api.docs.set("x", { collection: "alerts", id: "x", isPrivate: true });
    await hub.OnChange({ collection: "alerts", id: "x", operation: "update" });
    expect(sent.map((s) => s.event)).toEqual(["alerts", "alerts:delete"]);
    // Still private: nothing more.
    await hub.OnChange({ collection: "alerts", id: "x", operation: "update" });
    expect(sent).toHaveLength(2);
  });

  it("asks for published documents only on collections with drafts", async () => {
    const { hub, api, sent } = setup();
    hub.AddSocket("e", EDITOR);
    await hub.Subscribe("e", "stories");
    api.docs.set("s", { collection: "stories", id: "s", _status: "draft" });
    await hub.OnChange({ collection: "stories", id: "s", operation: "insert" });
    expect(sent).toHaveLength(0);
    expect(
      api.reads.every((r) =>
        r.path.includes("where%5B_status%5D%5Bequals%5D=published"),
      ),
    ).toBe(true);
    api.docs.set("s", { collection: "stories", id: "s", _status: "published" });
    await hub.OnChange({ collection: "stories", id: "s", operation: "update" });
    expect(sent).toHaveLength(1);
  });

  it("reads with the socket's locale and keeps one group per locale", async () => {
    const { hub, api } = setup();
    hub.AddSocket("it", ANONYMOUS, "it");
    hub.AddSocket("en", ANONYMOUS, "en");
    await hub.Subscribe("it", "alerts");
    await hub.Subscribe("en", "alerts");
    api.reads.length = 0;
    api.docs.set("x", { collection: "alerts", id: "x" });
    await hub.OnChange({ collection: "alerts", id: "x", operation: "insert" });
    expect(
      api.reads
        .map((r) => new URL(r.path, "http://x").searchParams.get("locale"))
        .sort(),
    ).toEqual(["en", "it"]);
  });

  it("forgets sockets and groups on unsubscribe and disconnect", async () => {
    const { hub, api, sent } = setup();
    hub.AddSocket("a", ANONYMOUS);
    await hub.Subscribe("a", ["alerts"]);
    expect(hub.SubscribedCollections()).toEqual(["alerts"]);
    expect(hub.Unsubscribe("a", ["alerts", "users"])).toEqual(["alerts"]);
    expect(hub.SubscribedCollections()).toEqual([]);
    await hub.Subscribe("a", "alerts");
    hub.RemoveSocket("a");
    api.docs.set("x", { collection: "alerts", id: "x" });
    await hub.OnChange({ collection: "alerts", id: "x", operation: "insert" });
    expect(sent).toHaveLength(0);
    expect(hub.AudiencesInUse().size).toBe(0);
  });

  it("waits the read delay from each change's arrival, without adding up queued waits", async () => {
    const { hub, api, sent } = setup({ readDelayMs: 150 });
    hub.AddSocket("a", ANONYMOUS);
    await hub.Subscribe("a", "alerts");
    for (const id of ["1", "2", "3"])
      api.docs.set(id, { collection: "alerts", id });
    const start = Date.now();
    const done = Promise.all(
      ["1", "2", "3"].map((id) =>
        hub.OnChange({ collection: "alerts", id, operation: "insert" }),
      ),
    );
    await new Promise((r) => setTimeout(r, 100));
    expect(sent).toHaveLength(0);
    await done;
    const elapsed = Date.now() - start;
    expect(sent.map((s) => s.data.id)).toEqual(["1", "2", "3"]);
    expect(elapsed).toBeGreaterThanOrEqual(140);
    expect(elapsed).toBeLessThan(400);
  });

  it("waits while the replica doesn't have the change, at most twice, then reads", async () => {
    let checks = 0;
    const { hub, api, sent } = setup({
      readDelayMs: 40,
      isCurrent: async () => ++checks >= 2,
    });
    hub.AddSocket("a", ANONYMOUS);
    await hub.Subscribe("a", "alerts");
    api.docs.set("1", { collection: "alerts", id: "1" });
    const start = Date.now();
    await hub.OnChange({ collection: "alerts", id: "1", operation: "insert" });
    expect(checks).toBe(2);
    expect(Date.now() - start).toBeGreaterThanOrEqual(75); // the delay, then one more wait
    expect(sent.map((s) => s.data.id)).toEqual(["1"]);

    checks = -100; // never current: three checks, then it reads anyway
    const warn = jest.fn();
    const stale = setup({
      readDelayMs: 10,
      isCurrent: async () => (++checks, false),
      log: { warn },
    });
    stale.hub.AddSocket("a", ANONYMOUS);
    await stale.hub.Subscribe("a", "alerts");
    stale.api.docs.set("2", { collection: "alerts", id: "2" });
    await stale.hub.OnChange({
      collection: "alerts",
      id: "2",
      operation: "insert",
    });
    expect(checks).toBe(-97);
    expect(stale.sent.map((s) => s.data.id)).toEqual(["2"]);
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining("reading anyway"),
    );
  });

  it("doesn't check the replica without a read delay", async () => {
    const isCurrent = jest.fn(async () => false);
    const { hub, api, sent } = setup({ readDelayMs: 0, isCurrent });
    hub.AddSocket("a", ANONYMOUS);
    await hub.Subscribe("a", "alerts");
    api.docs.set("1", { collection: "alerts", id: "1" });
    await hub.OnChange({ collection: "alerts", id: "1", operation: "insert" });
    expect(isCurrent).not.toHaveBeenCalled();
    expect(sent).toHaveLength(1);
  });

  it("keeps the order of changes within a collection and survives a failing read", async () => {
    const order: string[] = [];
    let fail = true;
    const { hub, sent } = setup({
      read: async (path) => {
        if (path.includes("where")) {
          const id = new URL(path, "http://x").searchParams.get(
            "where[id][equals]",
          );
          if (fail && id === "1") {
            fail = false;
            throw new Error("boom");
          }
          await new Promise((r) => setTimeout(r, id === "2" ? 20 : 0));
          order.push(id);
          return { status: 200, body: { docs: [{ id }] } };
        }
        return { status: 200, body: { docs: [] } };
      },
      log: { warn: () => undefined },
    });
    hub.AddSocket("a", ANONYMOUS);
    await hub.Subscribe("a", "alerts");
    void hub.OnChange({ collection: "alerts", id: "1", operation: "insert" });
    void hub.OnChange({ collection: "alerts", id: "2", operation: "insert" });
    await hub.OnChange({ collection: "alerts", id: "3", operation: "insert" });
    expect(order).toEqual(["2", "3"]);
    expect(sent.map((s) => s.data.id)).toEqual(["2", "3"]);
  });
});
