import { expect, test } from "@playwright/test";
import { Api, Login, UniqueSlug } from "./helpers";

test.describe("stories", () => {
  // The text editor of a story has buttons of its own (hr, large body), which
  // must share the editor's copy of slate-react.
  test("a story opens with its text editor, takes text and a line, and is saved", async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await Login(page);
    const title = UniqueSlug("story");
    const created = await Api(page, "POST", "/stories?draft=true", {
      title,
      slug: title,
      _status: "draft",
      // Without a block of text there is no editor on the page.
      body: [
        {
          blockType: "content",
          columns: [{ width: "full", alignment: "left" }],
        },
      ],
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const { id } = created.body.doc;

    await page.goto(`/admin/collections/stories/${id}`);
    // The SEO title further down has the same id.
    await expect(page.locator("#field-title").first()).toHaveValue(title);
    const editor = page.locator(".rich-text__editor").first();
    await expect(editor).toBeVisible();

    await editor.click();
    await page.keyboard.type("Written in the browser");
    await page.locator(".rich-text-hr-button").first().click();
    await expect(editor).toContainText("Written in the browser");
    await page.locator("#action-save-draft").click();
    await expect
      .poll(async () =>
        JSON.stringify(
          (
            await Api(
              page,
              "GET",
              `/stories/${id}?draft=true&depth=0&locale=all`,
            )
          ).body?.body,
        ),
      )
      .toMatch(/Written in the browser.*"type":"hr"/);
    expect(errors).toEqual([]);

    await Api(page, "DELETE", `/stories/${id}`);
  });
});
