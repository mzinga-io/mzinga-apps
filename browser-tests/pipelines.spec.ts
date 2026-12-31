import { expect, test, type Page } from "@playwright/test";
import { Api, Login, UniqueSlug } from "./helpers";

/** Inside the app: the page isn't loaded again. */
const goInApp = (page: Page, path: string) =>
  page.evaluate((to) => {
    history.pushState({}, "", to);
    dispatchEvent(new PopStateEvent("popstate", { state: {} }));
  }, path);

test("a credential made in the same tab can be chosen in a pipeline", async ({
  page,
}) => {
  const name = UniqueSlug("mail");
  const form = "/admin/collections/pipelines/create";
  const credential = page.locator("#field-onError__credential");
  await Login(page);
  await page.goto(form);
  await credential.locator("input").first().click();
  await expect(credential.locator(".rs__menu")).toBeVisible();
  await expect(credential.getByRole("option", { name })).toHaveCount(0);

  await goInApp(page, "/admin/collections/pipeline-credentials");
  await expect(credential).toHaveCount(0);
  const { status, body } = await Api(page, "POST", "/pipeline-credentials", {
    name,
    type: "smtp",
    host: "smtp.example.com",
    port: 587,
    from: "mzinga@example.com",
  });
  expect(status).toBe(201);
  try {
    await goInApp(page, form);
    await credential.locator("input").first().click();
    await credential.getByRole("option", { name }).click();
    await expect(credential.locator(".rs__single-value")).toHaveText(name);
    await expect(credential.getByRole("status")).toHaveCount(0);

    // Only a box with a list has an arrow.
    await expect(credential.locator(".icon--chevron")).toBeVisible();
    const emails = page.locator(".field-type.has-many", { hasText: "Notify" });
    await expect(emails.getByText("Enter a value")).toBeVisible();
    await expect(emails.locator(".icon--chevron")).toBeHidden();
  } finally {
    await Api(page, "DELETE", `/pipeline-credentials/${body.doc.id}`);
  }
});
