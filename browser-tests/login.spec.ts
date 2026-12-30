import { expect, test } from "@playwright/test";
import { SECOND_STEP_PATH } from "../src/secondStep/SecondStepModel";
import { SESSIONS_PATH } from "../src/sessions/SessionModel";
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
      password: `A1${crypto.randomUUID()}`,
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

  test("asks for a new password after a temporary one", async ({
    page,
    browser,
  }) => {
    await Login(page);
    const person = {
      email: `${UniqueSlug("temporary")}@example.com`,
      password: `A1${crypto.randomUUID()}`,
    };
    const user = {
      ...person,
      firstName: "New",
      lastName: "Person",
      roles: ["editor"],
      mustChangePassword: true,
    };
    const weak = await Api(page, "POST", "/users", {
      ...user,
      password: "short",
    });
    expect(weak.status).toBe(400);
    const created = await Api(page, "POST", "/users", user);
    expect(created.status).toBe(201);

    const own = await (await browser.newContext()).newPage();
    await FillLogin(own, person);
    await expect(own.getByText("Choose a new password")).toBeVisible();
    const choose = async (password: string) => {
      await own.getByLabel("New password").fill(password);
      await own.getByLabel("The same again").fill(password);
      await own.getByRole("button", { name: "Save and log in" }).click();
    };
    await choose("short");
    await expect(own.getByRole("alert")).toContainText("Still needs");
    const password = `B2${crypto.randomUUID()}`;
    await choose(password);
    await expect(own.locator(".nav__log-out")).toBeAttached();

    const next = await (await browser.newContext()).newPage();
    await Login(next, { ...person, password });

    await Api(page, "DELETE", `/users/${created.body.doc.id}`);
  });

  test("ends a session elsewhere, and refuses an expired account", async ({
    page,
    browser,
  }) => {
    await Login(page);
    const person = {
      email: `${UniqueSlug("sessions")}@example.com`,
      password: `A1${crypto.randomUUID()}`,
    };
    const created = await Api(page, "POST", "/users", {
      ...person,
      firstName: "Two",
      lastName: "Places",
      roles: ["editor"],
    });
    expect(created.status).toBe(201);
    const address = `/users/${created.body.doc.id}`;

    const elsewhere = await (await browser.newContext()).newPage();
    await Login(elsewhere, person);
    const here = await (await browser.newContext()).newPage();
    await Login(here, person);
    await here.goto(`/admin${SESSIONS_PATH}`);
    await expect(here.locator("[data-session]")).toHaveCount(2);
    await expect(here.getByText("You are here")).toHaveCount(1);
    await here.getByRole("button", { name: "End this session" }).click();
    await expect(here.getByText("The session is over.")).toBeVisible();
    await expect(here.locator("[data-session]")).toHaveCount(1);
    await elsewhere.goto("/admin/account");
    await expect(elsewhere).toHaveURL(/\/admin\/login/);

    const expire = (accountExpiresAt: string | null) =>
      page.request.patch(`/api${address}`, { data: { accountExpiresAt } });
    expect((await expire(new Date().toISOString())).ok()).toBe(true);
    await FillLogin(elsewhere, person);
    await expect(elsewhere.getByRole("alert")).toContainText("expired");
    expect((await Api(here, "GET", "/users/sessions")).status).toBe(401);
    expect((await expire(null)).ok()).toBe(true);
    expect((await Api(here, "GET", "/users/sessions")).status).toBe(200);

    await Api(page, "DELETE", address);
  });
});
