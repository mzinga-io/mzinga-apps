import { IsCurrent, ModelFreshness } from "../../../src/realtime/Freshness";

describe("IsCurrent", () => {
  const at = Date.parse("2026-12-19T10:00:05.000Z");

  it("compares with the updatedAt the change wrote, exactly", () => {
    const version = Date.parse("2026-12-19T10:00:01.500Z"); // a slow write: well before `at`
    expect(IsCurrent("2026-12-19T10:00:01.500Z", { version, at })).toBe(true);
    expect(IsCurrent("2026-12-19T10:00:01.499Z", { version, at })).toBe(false);
  });

  it("otherwise accepts a copy within a second of the change time", () => {
    expect(IsCurrent("2026-12-19T10:00:05.000Z", { at })).toBe(true);
    expect(IsCurrent("2026-12-19T10:00:04.200Z", { at })).toBe(true);
    expect(IsCurrent(new Date("2026-12-19T10:00:06.000Z"), { at })).toBe(true);
    expect(IsCurrent("2026-12-19T10:00:03.000Z", { at })).toBe(false);
  });

  it("has nothing to compare without a change time or a timestamp", () => {
    expect(IsCurrent("2026-12-19T10:00:03.000Z", {})).toBe(true);
    expect(IsCurrent(undefined, { at })).toBe(true);
    expect(IsCurrent("not a date", { at })).toBe(true);
  });
});

describe("ModelFreshness", () => {
  const at = Date.parse("2026-12-19T10:00:05.000Z");
  const payloadWith = (doc: unknown, fail = false) =>
    ({
      db: {
        collections: {
          alerts: {
            findOne: () => ({
              lean: async () => {
                if (fail) throw new Error("Cast to ObjectId failed");
                return doc;
              },
            }),
          },
        },
      },
    }) as any;

  it("is current when the copy has the change", async () => {
    const check = ModelFreshness(payloadWith({ updatedAt: new Date(at) }));
    expect(
      await check({ collection: "alerts", id: "1", operation: "update", at }),
    ).toBe(true);
  });

  it("is behind when the document is missing or older", async () => {
    expect(
      await ModelFreshness(payloadWith(null))({
        collection: "alerts",
        id: "1",
        operation: "insert",
        at,
      }),
    ).toBe(false);
    expect(
      await ModelFreshness(payloadWith({ updatedAt: new Date(at - 5000) }))({
        collection: "alerts",
        id: "1",
        operation: "update",
        at,
      }),
    ).toBe(false);
  });

  it("doesn't check deletes, unknown collections, or IDs the schema can't cast", async () => {
    const check = ModelFreshness(payloadWith(null));
    expect(
      await check({ collection: "alerts", id: "1", operation: "delete", at }),
    ).toBe(true);
    expect(
      await check({ collection: "nope", id: "1", operation: "insert", at }),
    ).toBe(true);
    expect(
      await ModelFreshness(payloadWith(null, true))({
        collection: "alerts",
        id: "x",
        operation: "insert",
        at,
      }),
    ).toBe(true);
  });
});
