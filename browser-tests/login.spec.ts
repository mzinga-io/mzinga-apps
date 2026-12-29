import { expect, test } from "@playwright/test";
import { SECOND_STEP_PATH } from "../src/secondStep/SecondStepModel";
import { TotpCode } from "../src/secondStep/Totp";
import { Admin, Api, FillLogin, Login, UniqueSlug } from "./helpers";

test.describe("login", () => {
  test("sends an anonymous visitor to the login page", async ({ page }) => {
    await page.goto("/admin/collections/customEntities");
    await expect(page).toHaveURL(/\/admin\/login/);
    await expect(page.locator("#field-email")).toBeVisible();
  });

  test("refuses a wrong password", async ({ page }) => {
    await FillLogin(page, { ...Admin(), password: "not-the-password" });
    await expect(page.locator("form [role=alert]")).toContainText("incorrect");
    await expect(page).toHaveURL(/\/admin\/login/);
  });

  test("logs in and out", async ({ page }) => {
    await Login(page);
    await expect(page.locator("#nav-permissions")).toBeAttached();
    // The page says "logged out" before the request ends: wait for the answer.
    const loggedOut = page.waitForResponse(/\/api\/users\/logout/);
    await page.goto("/admin/logout");
    expect((await loggedOut).ok()).toBe(true);
    await expect(
      page.getByText("You have been logged out successfully."),
    ).toBeVisible();
    await page.goto("/admin");
    await expect(page).toHaveURL(/\/admin\/login/);
  });

  test("asks for a code after the second step is set up", async ({
    page,
    browser,
  }) => {
    await Login(page);
    const person = {
      email: `${UniqueSlug("second-step")}@example.com`,
      password: crypto.randomUUID(),
    };
    const created = await Api(page, "POST", "/users", {
      ...person,
      firstName: "Second",
      lastName: "Step",
      roles: ["editor"],
    });
    expect(created.status).toBe(201);

    const own = await (await browser.newContext()).newPage();
    await Login(own, person);
    await own.goto(`/admin${SECOND_STEP_PATH}`);
    await own.getByRole("button", { name: "Set it up" }).click();
    await own.getByLabel("Your password").fill(person.password);
    await own.getByRole("button", { name: "Continue" }).click();
    await own.getByRole("button", { name: /With an app/ }).click();
    const key = own.getByText("Type this key in the app:").locator("span");
    const secret = (await key.last().innerText()).replace(/\s/g, "");
    const step = Math.floor(Date.now() / 30_000);
    await own
      .getByRole("textbox", { name: "Code" })
      .fill(TotpCode(secret, step));
    await own.getByRole("button", { name: "Turn it on" }).click();
    await own.getByRole("button", { name: "I saved them" }).click();
    await expect(own.getByText("Second step at login: on")).toBeVisible();

    const next = await (await browser.newContext()).newPage();
    await FillLogin(next, person);
    await expect(next.getByText("Enter your code")).toBeVisible();
    // The next code: each one is good once.
    await next
      .getByRole("textbox", { name: "Code" })
      .fill(TotpCode(secret, step + 1));
    await next.getByRole("button", { name: "Login" }).click();
    await expect(next.locator(".nav__log-out")).toBeAttached();

    await Api(page, "DELETE", `/users/${created.body.doc.id}`);
  });
});
