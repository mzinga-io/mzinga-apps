import { expect, test } from "@playwright/test";
import { Api, Login, UniqueSlug } from "./helpers";

test.describe("custom entities", () => {
  test("a definition published in the form can be used, deleted and restored", async ({
    page,
  }) => {
    const slug = UniqueSlug("films");
    await Login(page);

    // Publish the definition: a template of the form.
    await page.goto("/admin/collections/customEntities/create");
    await page.locator("#field-name").fill(slug);
    await page.locator("#field-slug").fill(slug);
    await page.locator(".rs__control").first().click();
    await page.getByRole("option", { name: "Simple", exact: true }).click();
    await expect(page.locator(".monaco-editor").first()).toContainText(
      "accessByRoles",
    );
    await page.locator("#action-save").click();
    await expect(page).toHaveURL(/customEntities\/[0-9a-f]{24}/);
    const id = page.url().split("/").pop();

    // It works without a restart: a document can be created in its form.
    await expect
      .poll(async () => (await Api(page, "GET", `/${slug}`)).status)
      .toBe(200);
    await page.goto(`/admin/collections/${slug}/create`);
    await page.locator("#field-title").fill("Metropolis");
    await page.locator("#action-save").click();
    await expect(page).toHaveURL(new RegExp(`${slug}/[0-9a-f]{24}`));
    await page.goto(`/admin/collections/${slug}`);
    await expect(
      page.locator("tbody tr", { hasText: "Metropolis" }),
    ).toHaveCount(1);

    // Deleted, it can be restored from the list, and its documents are back.
    expect((await Api(page, "DELETE", `/customEntities/${id}`)).status).toBe(
      200,
    );
    await page.goto("/admin/collections/customEntities");
    const row = page.locator("tbody tr", { hasText: slug });
    await expect(page.getByText(/^Deleted definitions/)).toBeVisible();
    await expect(row).toHaveCount(0);
    await page.getByText(/^Deleted definitions/).click();
    await page
      .locator("li", { hasText: slug })
      .getByRole("button", { name: "Restore" })
      .click();
    await expect(row).toHaveCount(1);
    await expect
      .poll(async () => (await Api(page, "GET", `/${slug}`)).body?.totalDocs)
      .toBe(1);

    // Leave nothing behind.
    const { body } = await Api(page, "GET", `/${slug}`);
    await Api(page, "DELETE", `/${slug}/${body.docs[0].id}`);
    const { body: definitions } = await Api(
      page,
      "GET",
      `/customEntities?where[slug][equals]=${slug}`,
    );
    await Api(page, "DELETE", `/customEntities/${definitions.docs[0].id}`);
  });

  test("a definition from the API, without a kind, is shown and stays as it is", async ({
    page,
  }) => {
    const slug = UniqueSlug("books");
    await Login(page);
    const created = await Api(page, "POST", "/customEntities", {
      name: slug,
      slug,
      _status: "published",
      jsonDefinition: {
        json: {
          slug,
          accessByRoles: { read: ["admin"] },
          fields: [{ name: "isbn", type: "text" }],
        },
      },
    });
    expect(created.status).toBe(201);
    const { id } = created.body.doc;

    await page.goto(`/admin/collections/customEntities/${id}`);
    await expect(page.locator(".monaco-editor").first()).toContainText("isbn");
    await expect(
      page.getByText(/wasn't made from one of the templates/),
    ).toBeVisible();
    await page.locator("#field-name").fill(`${slug} renamed`);
    const saved = page.waitForResponse(
      (res) => res.request().method() === "PATCH" && res.url().includes(id),
    );
    await page.locator("#action-save").click();
    expect((await saved).status()).toBe(200);
    const { body } = await Api(page, "GET", `/customEntities/${id}`);
    expect(body.name).toBe(`${slug} renamed`);
    expect(body.jsonDefinition.json.fields).toEqual([
      expect.objectContaining({ name: "isbn", type: "text" }),
    ]);

    await Api(page, "DELETE", `/customEntities/${id}`);
  });
});
