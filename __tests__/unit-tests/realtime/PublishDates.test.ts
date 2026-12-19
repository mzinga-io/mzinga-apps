import {
  FutureTime,
  ModelPublishDates,
  PENDING_LIMIT,
} from "../../../src/realtime/PublishDates";

const query = (result: any) => {
  const chain: any = {
    sort: jest.fn(() => chain),
    limit: jest.fn(() => chain),
    lean: jest.fn(async () => result),
  };
  return chain;
};

const payloadWith = (fields: any[], model: any) =>
  ({
    collections: { alerts: { config: { fields } } },
    db: { collections: { alerts: model } },
  }) as any;

describe("PublishDates", () => {
  it("keeps only valid future times", () => {
    expect(FutureTime(undefined, 10)).toBeUndefined();
    expect(FutureTime("nope", 10)).toBeUndefined();
    expect(FutureTime(new Date(5), 10)).toBeUndefined();
    expect(FutureTime(new Date(20), 10)).toBe(20);
    expect(FutureTime("1970-01-01T00:00:00.020Z", 10)).toBe(20);
  });

  it("reads the publish date only for collections that have one", async () => {
    const future = new Date(Date.now() + 60_000);
    const model = {
      findOne: jest.fn(() => query({ publishDate: future })),
      find: jest.fn(() => query([{ _id: "a", publishDate: future }])),
    };
    const dates = ModelPublishDates(
      payloadWith([{ name: "publishDate", type: "date" }], model),
    );
    await expect(
      dates.publishAt({ collection: "alerts", id: "1", operation: "update" }),
    ).resolves.toBe(future.getTime());
    expect(model.findOne).toHaveBeenCalledWith(
      { _id: "1" },
      { publishDate: 1 },
    );
    await expect(dates.pendingPublishes("alerts")).resolves.toEqual([
      { id: "a", at: future.getTime() },
    ]);
    const chain = model.find.mock.results[0].value;
    expect(chain.limit).toHaveBeenCalledWith(PENDING_LIMIT);

    const without = ModelPublishDates(payloadWith([{ name: "title" }], model));
    model.findOne.mockClear();
    await expect(
      without.publishAt({ collection: "alerts", id: "1", operation: "update" }),
    ).resolves.toBeUndefined();
    await expect(without.pendingPublishes("alerts")).resolves.toEqual([]);
    expect(model.findOne).not.toHaveBeenCalled();
  });
});
