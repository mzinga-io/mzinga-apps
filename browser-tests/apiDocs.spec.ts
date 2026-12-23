import { expect, test } from "@playwright/test";
import { Api, Login, UniqueSlug } from "./helpers";

test.describe("API documentation page", () => {
  test("needs a login", async ({ page }) => {
    const res = await page.goto("/api-docs");
    expect(res?.status()).toBe(401);
    await page.getByRole("link", { name: "Log in to the backoffice" }).click();
    await expect(page.locator("#field-email")).toBeVisible();
  });

  test("describes both APIs to an admin and sends requests", async ({
    page,
    baseURL,
  }) => {
    const elsewhere: string[] = [];
    const errors: string[] = [];
    await Login(page);
    await expect(page.locator("#nav-api-docs")).toHaveAttribute(
      "href",
      /\/api-docs$/,
    );
    page.on("request", (request) => {
      const address = request.url();
      if (address.startsWith("http") && !address.startsWith(baseURL as string))
        elsewhere.push(address);
    });
    page.on("console", (message) => {
      if (message.type() === "error") errors.push(message.text());
    });
    page.on("pageerror", (error) => errors.push(error.message));

    await page.goto("/api-docs");
    await expect(
      page.getByRole("heading", { name: /Mzinga content API/ }),
    ).toBeVisible();

    // A write: the session cookie is accepted with the page's Origin header.
    const slug = UniqueSlug("docs");
    await page.locator(".opblock-tag", { hasText: /^tags/i }).first().click();
    const post = page
      .locator(".opblock-post")
      .filter({ has: page.locator('[data-path="/tags"]') });
    await post.locator(".opblock-summary-control").click();
    await post.getByRole("button", { name: "Try it out" }).click();
    await post
      .locator("textarea.body-param__text")
      .fill(JSON.stringify({ name: slug, slug }));
    const answer = page.waitForResponse(
      (res) =>
        res.request().method() === "POST" &&
        new URL(res.url()).pathname === "/api/tags",
    );
    await post.getByRole("button", { name: "Execute" }).click();
    const created = await answer;
    expect(created.status()).toBe(201);
    await Api(page, "DELETE", `/tags/${(await created.json()).doc.id}`);

    await page
      .locator(".topbar select")
      .selectOption({ label: "Management API" });
    await page
      .locator(".opblock-tag", { hasText: /^event-subscriptions/ })
      .click();
    await expect(
      page.locator('[data-path="/event-subscriptions"]').first(),
    ).toBeVisible();
    expect(elsewhere).toEqual([]);
    expect(errors).toEqual([]);
  });

  test("shows editors the content API only, other roles nothing", async ({
    page,
    browser,
  }) => {
    await Login(page);
    for (const role of ["editor", "public"]) {
      const user = {
        email: `${UniqueSlug(role)}@example.com`,
        password: UniqueSlug("Pass-word-1"),
      };
      const created = await Api(page, "POST", "/users", {
        ...user,
        firstName: "Browser",
        lastName: "Test",
        roles: [role],
      });
      expect(created.status).toBe(201);
      const context = await browser.newContext();
      const other = await context.newPage();
      await Api(other, "POST", "/users/login", user);
      const res = await other.goto("/api-docs");
      expect(res?.status()).toBe(role === "editor" ? 200 : 403);
      if (role === "editor") {
        await expect(other.locator(".topbar select option")).toHaveText([
          "Content API",
        ]);
      }
      await context.close();
      await Api(page, "DELETE", `/users/${created.body.doc.id}`);
    }
  });
});
