import { describe, expect, it } from "@jest/globals";
import {
  DefinitionChanges,
  DefinitionImpacts,
} from "../../../src/customizations/DefinitionDiff";

const text = (name: string, extra = {}) => ({ name, type: "text", ...extra });
const definition = (fields: any[], extra = {}) => ({
  slug: "books",
  fields,
  ...extra,
});

describe("definition changes", () => {
  it("finds nothing between equal definitions, whatever the key order", () => {
    expect(
      DefinitionChanges(
        definition([{ name: "title", type: "text", required: true }]),
        definition([{ required: true, type: "text", name: "title" }]),
      ),
    ).toEqual([]);
  });

  it("lists added, removed and changed fields", () => {
    expect(
      DefinitionChanges(
        definition([text("title"), text("isbn")]),
        definition([text("title", { required: true }), text("author")]),
      ),
    ).toEqual([
      { path: "author", change: "added", destructive: false },
      {
        path: "isbn",
        change: "removed",
        destructive: true,
        reason: "field removed",
      },
      {
        path: "title",
        change: "changed",
        settings: ["required"],
        destructive: false,
      },
    ]);
  });

  it("ignores where a field sits in rows, collapsibles and unnamed tabs", () => {
    expect(
      DefinitionChanges(
        definition([text("title"), text("isbn")]),
        definition([
          { type: "row", fields: [text("title")] },
          { type: "tabs", tabs: [{ label: "More", fields: [text("isbn")] }] },
        ]),
      ),
    ).toEqual([]);
  });

  it("treats a move into a named tab or group as removed and added", () => {
    const changes = DefinitionChanges(
      definition([text("isbn")]),
      definition([
        { type: "tabs", tabs: [{ name: "more", fields: [text("isbn")] }] },
      ]),
    );
    expect(changes.map((c) => [c.path, c.change, c.destructive])).toEqual([
      ["isbn", "removed", true],
      ["more", "added", false],
      ["more.isbn", "added", false],
    ]);
  });

  it("reports a removed container once", () => {
    const changes = DefinitionChanges(
      definition([{ name: "address", type: "group", fields: [text("city")] }]),
      definition([]),
    );
    expect(changes.map((c) => c.path)).toEqual(["address"]);
  });

  it.each([
    ["type", text("a"), { name: "a", type: "number" }],
    ["localized", text("a"), text("a", { localized: true })],
    [
      "hasMany",
      { name: "a", type: "select", options: ["x"] },
      { name: "a", type: "select", options: ["x"], hasMany: true },
    ],
    [
      "relationTo",
      { name: "a", type: "relationship", relationTo: ["x", "y"] },
      { name: "a", type: "relationship", relationTo: ["x"] },
    ],
    [
      "relationTo",
      { name: "a", type: "relationship", relationTo: "x" },
      { name: "a", type: "relationship", relationTo: ["x"] },
    ],
  ])("marks a changed %s as destructive", (setting, before, after) => {
    const [change] = DefinitionChanges(
      definition([before]),
      definition([after]),
    );
    expect(change).toMatchObject({
      path: "a",
      change: "changed",
      settings: [setting],
      destructive: true,
    });
  });

  it("allows changes that keep the stored values", () => {
    const changes = DefinitionChanges(
      definition([
        text("a"),
        { name: "b", type: "select", options: ["x"] },
        text("c"),
      ]),
      definition([
        { name: "a", type: "textarea" },
        {
          name: "b",
          type: "select",
          options: ["x", { label: "Y", value: "y" }],
        },
        text("c", { label: "C", admin: { hidden: true } }),
      ]),
    );
    expect(changes.map((c) => c.destructive)).toEqual([false, false, false]);
  });

  it("gives the removed options and the data path to count documents", () => {
    const [impact] = DefinitionImpacts(
      definition([
        {
          name: "copies",
          type: "array",
          fields: [
            {
              name: "state",
              type: "select",
              options: ["new", { label: "Old", value: "old" }],
            },
          ],
        },
      ]),
      definition([
        {
          name: "copies",
          type: "array",
          fields: [{ name: "state", type: "select", options: ["new"] }],
        },
      ]),
    );
    expect(impact).toMatchObject({
      path: "copies.state",
      collection: "books",
      dataPath: "copies.state",
      values: ["old"],
    });
  });

  it("falls back to the container for blocks and localized containers", () => {
    const impacts = DefinitionImpacts(
      definition([
        {
          name: "content",
          type: "blocks",
          blocks: [
            { slug: "hero", fields: [text("title"), text("sub")] },
            { slug: "quote", fields: [text("by")] },
          ],
        },
        {
          name: "seo",
          type: "group",
          localized: true,
          fields: [text("x"), text("y")],
        },
      ]),
      definition([
        {
          name: "content",
          type: "blocks",
          blocks: [{ slug: "hero", fields: [text("title")] }],
        },
        { name: "seo", type: "group", localized: true, fields: [text("x")] },
      ]),
    );
    expect(impacts.map((i) => [i.path, i.dataPath])).toEqual([
      ["content[hero].sub", "content"],
      ["content[quote]", "content"],
      ["seo.y", "seo"],
    ]);
  });

  it("compares settings, and extensions with the collection they apply to", () => {
    expect(
      DefinitionChanges(
        definition([], { auth: true, labels: { plural: "Books" } }),
        definition([], { labels: { plural: "All books" } }),
      ),
    ).toEqual([
      {
        path: "$auth",
        change: "removed",
        destructive: true,
        reason: "auth is turned off",
      },
      { path: "$labels", change: "changed", destructive: false },
    ]);
    const extension = (fields: any[], collection = "users") => ({
      slug: "users-ext",
      extends: { collection, fields },
    });
    expect(
      DefinitionImpacts(extension([text("badge")]), extension([])),
    ).toMatchObject([
      { path: "extends:badge", change: "removed", collection: "users" },
    ]);
    expect(
      DefinitionChanges(extension([]), extension([], "media")),
    ).toMatchObject([{ path: "$extends", destructive: true }]);
  });
});
