import { expect, test } from "@playwright/test";
import { Admin, FillLogin, Login } from "./helpers";

test.describe("login", () => {
  test("sends an anonymous visitor to the login page", async ({ page }) => {
    await page.goto("/admin/collections/customEntities");
    await expect(page).toHaveURL(/\/admin\/login/);
    await expect(page.locator("#field-email")).toBeVisible();
  });

  test("refuses a wrong password", async ({ page }) => {
    await FillLogin(page, { ...Admin(), password: "not-the-password" });
    await expect(page.locator(".Toastify__toast--error")).toBeVisible();
    await expect(page).toHaveURL(/\/admin\/login/);
  });

  test("logs in and out", async ({ page }) => {
    await Login(page);
    await expect(page.locator("#nav-permissions")).toBeAttached();
    await page.goto("/admin/logout");
    await expect(
      page.getByText("You have been logged out successfully."),
    ).toBeVisible();
    await page.goto("/admin");
    await expect(page).toHaveURL(/\/admin\/login/);
  });
});
