import { expect, test } from "@playwright/test";
import { Api, Login, UniqueSlug } from "./helpers";

test.describe("permissions page", () => {
  test("shows what each role can do", async ({ page }) => {
    await Login(page);
    await page.goto("/admin/permissions");
    await expect(
      page.getByRole("heading", { name: "Permissions" }),
    ).toBeVisible();
    // The template has the breadcrumbs: a second bar would cover the table.
    await expect(page.locator(".step-nav")).toHaveCount(1);
    const headers = page.locator("thead th");
    await expect(headers.filter({ hasText: "Anonymous" })).toHaveCount(1);
    await expect(headers.filter({ hasText: /^Admin$/ })).toHaveCount(1);

    // The names of the roles stay in sight further down.
    const table = page.getByRole("region", {
      name: "Permissions",
    });
    await table.evaluate((element) => element.scrollTo(0, 2000));
    const top = async (part: typeof table) =>
      Math.round((await part.boundingBox())!.y);
    expect(
      await table.evaluate((element) => element.scrollTop),
    ).toBeGreaterThan(500);
    expect(
      Math.abs((await top(headers.first())) - (await top(table))),
    ).toBeLessThan(3);

    // One collection, one role: admins manage custom entities, others don't.
    await page.getByPlaceholder("Filter collections").fill("customEntities");
    const read = page
      .locator("tbody tr")
      .filter({ has: page.locator("td:first-child", { hasText: /^read$/ }) });
    await expect(read).toHaveCount(1);
    await page.getByLabel("Role").selectOption({ label: "Admin" });
    await expect(headers).toHaveCount(3);
    await expect(read.locator("td").nth(1)).toContainText("denied");
    await expect(read.locator("td").nth(2)).toContainText("allowed");
  });

  test("is only for admins", async ({ page, browser }) => {
    await Login(page);
    const editor = {
      email: `${UniqueSlug("editor")}@example.com`,
      password: UniqueSlug("Pass-word-1"),
    };
    const created = await Api(page, "POST", "/users", {
      ...editor,
      firstName: "Browser",
      lastName: "Test",
      roles: ["editor"],
    });
    expect(created.status).toBe(201);

    const context = await browser.newContext();
    const editorPage = await context.newPage();
    await Login(editorPage, editor);
    await expect(editorPage.locator("#nav-permissions")).toHaveCount(0);
    await editorPage.goto("/admin/permissions");
    await expect(
      editorPage.getByText("Only admins can see this page."),
    ).toBeVisible();
    expect((await Api(editorPage, "GET", "/admin/permissions")).status).toBe(
      403,
    );
    expect(
      (await Api(editorPage, "GET", "/management/v1/instances")).status,
    ).toBe(403);
    await context.close();

    await Api(page, "DELETE", `/users/${created.body.doc.id}`);
  });
});
