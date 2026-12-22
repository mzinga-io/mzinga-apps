import { expect, type Page } from "@playwright/test";

const required = (name: string): string => {
  const value = process.env[name];
  if (!value) {
    throw new Error(`${name} is required`);
  }
  return value;
};

export const Admin = () => ({
  email: process.env.CI_ADMIN_EMAIL || "ci-admin@example.com",
  password: required("CI_ADMIN_PASSWORD"),
});

export const FillLogin = async (
  page: Page,
  { email, password }: { email: string; password: string },
) => {
  await page.goto("/admin/login");
  await page.locator("#field-email").fill(email);
  await page.locator("#field-password").fill(password);
  await page.locator("form button[type=submit]").click();
};

export const Login = async (page: Page, user = Admin()) => {
  await FillLogin(page, user);
  // The dashboard, not only its URL: leaving earlier would cut the login short.
  await expect(page.locator(".nav__log-out")).toBeAttached();
};

/** Calls the API with the session of the page. */
export const Api = async (
  page: Page,
  method: "GET" | "POST" | "DELETE",
  path: string,
  data?: unknown,
) => {
  const res = await page.request.fetch(`/api${path}`, { method, data });
  return { status: res.status(), body: await res.json().catch(() => null) };
};

/** A slug that no earlier run used. */
export const UniqueSlug = (prefix: string) =>
  `${prefix}-${Date.now().toString(36)}`;
