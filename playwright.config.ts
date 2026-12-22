import { defineConfig, devices } from "@playwright/test";

/**
 * Browser tests of the backoffice. They need a running backoffice
 * (BACKOFFICE_URL) and an admin of it (CI_ADMIN_EMAIL, CI_ADMIN_PASSWORD).
 * They create and delete data: never point them at an environment in use.
 */
export default defineConfig({
  testDir: "./browser-tests",
  // One database: the files run one after the other.
  workers: 1,
  forbidOnly: Boolean(process.env.CI),
  // A retry hides flaky tests, so none by default.
  retries: 0,
  timeout: 60_000,
  expect: { timeout: 15_000 },
  reporter: process.env.CI
    ? [["list"], ["junit", { outputFile: "junit-browser.xml" }]]
    : "list",
  outputDir: "browser-test-results",
  use: {
    ...devices["Desktop Chrome"],
    baseURL: process.env.BACKOFFICE_URL || "http://localhost:3000",
    actionTimeout: 15_000,
    // The admin answers in the language of the browser.
    locale: "en-US",
    screenshot: "only-on-failure",
  },
});
