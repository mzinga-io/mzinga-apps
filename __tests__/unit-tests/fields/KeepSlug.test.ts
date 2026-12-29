import { SlugField } from "../../../src/fields/SlugField";

const beforeValidate = async (args: any) => {
  let { value } = args;
  for (const hook of (SlugField.Get() as any).hooks.beforeValidate) {
    value = await hook({ ...args, value });
  }
  return value;
};

describe("slug", () => {
  const originalDoc = { id: "1", slug: "one", title: "One" };
  it("comes from the title of a new document", async () => {
    expect(
      await beforeValidate({ operation: "create", data: { title: "The One" } }),
    ).toBe("the-one");
  });
  it("stays when a change doesn't send it", async () => {
    for (const data of [{ title: "Uno" }, { summary: "S" }]) {
      expect(
        await beforeValidate({ operation: "update", data, originalDoc }),
      ).toBe("one");
    }
  });
  it("changes when it is sent, and is made again when it is cleared", async () => {
    const change = { operation: "update", data: { title: "Uno" }, originalDoc };
    expect(await beforeValidate({ ...change, value: "New One" })).toBe(
      "new-one",
    );
    expect(await beforeValidate({ ...change, value: "" })).toBe("uno");
  });
});
