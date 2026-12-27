import { expect, test } from "@playwright/test";
import { Api, Login, UniqueSlug } from "./helpers";

test.describe("audit log page", () => {
  test("filters by collection, type of operation and administration", async ({
    page,
  }) => {
    await Login(page);
    const slug = UniqueSlug("audit");
    const created = await Api(page, "POST", "/tags", { name: slug, slug });
    expect(created.status).toBe(201);
    const { id } = created.body.doc;
    expect((await Api(page, "DELETE", `/tags/${id}`)).status).toBe(200);

    await page.goto("/admin/collections/audit-log");
    const rows = page.locator("table tbody tr");
    await expect(rows.first()).toBeVisible();

    // A filter chosen at once stays, although the list still writes its own
    // settings into the address.
    await page.getByLabel("Administration only").click();
    await page.waitForTimeout(1500);
    await expect(page.getByLabel("Administration only")).toBeChecked();
    await page.getByLabel("Administration only").click();
    await expect(page).not.toHaveURL(/administration/);

    await page.locator("#audit-filter-collections").fill("Tags");
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/collectionSlug/);
    await page.locator("#audit-filter-actions").fill("delete");
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/action/);
    await expect(rows.filter({ hasText: id })).toHaveCount(1);
    await expect(rows.filter({ hasText: "create" })).toHaveCount(0);

    // Content isn't administration.
    await page.getByLabel("Administration only").click();
    await expect(page).toHaveURL(/administration/);
    await expect(rows).toHaveCount(0);

    // A shared address shows the same filters.
    await page.reload();
    await expect(page.getByLabel("Administration only")).toBeChecked();
    // Changed at once, too.
    await page.getByLabel("Administration only").click();
    await page.waitForTimeout(1500);
    await expect(page.getByLabel("Administration only")).not.toBeChecked();
    await expect(page).toHaveURL(/collectionSlug/);
  });
});
