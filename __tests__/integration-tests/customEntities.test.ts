import { config } from "dotenv";
import crypto from "node:crypto";

config();
const { PAYLOAD_PUBLIC_SERVER_URL, API_KEY } = process.env;
const ADMIN = `api-clients API-Key ${API_KEY}`;

const call = async (
  method: string,
  path: string,
  body?: unknown,
  authorization: string | null = ADMIN,
) => {
  const res = await fetch(`${PAYLOAD_PUBLIC_SERVER_URL}/api${path}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(authorization ? { Authorization: authorization } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json: any;
  try {
    json = JSON.parse(text);
  } catch {
    json = text;
  }
  return { status: res.status, json };
};

/** Waits until the collection answers with this status: it is registered live. */
const served = async (slug: string, status: number) => {
  for (let i = 0; i < 40; i++) {
    if ((await call("GET", `/${slug}?limit=1`)).status === status) return;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`/${slug} never answered ${status}`);
};

describe("custom entity definitions", () => {
  const slug = `books-${crypto.randomUUID().substring(0, 8)}`;
  const title = { name: "title", type: "text" };
  const isbn = { name: "isbn", type: "text" };
  const ids: string[] = [];
  const definition = (fields: object[]) => ({
    name: slug,
    slug,
    jsonDefinition: { kind: "collection", json: { fields } },
    _status: "published",
  });

  afterAll(async () => {
    await call("DELETE", `/${slug}?where[id][exists]=true`);
    for (const id of ids) {
      await call("DELETE", `/customEntities/${id}`);
    }
  });

  const audit = async (documentId: string) => {
    const { json } = await call(
      "GET",
      `/management/v1/audit-log?collection=customEntities&documentId=${documentId}&limit=20`,
    );
    return json.docs as { action: string; details: any }[];
  };

  it("refuses a second definition with the same slug", async () => {
    const created = await call(
      "POST",
      "/customEntities",
      definition([title, isbn]),
    );
    expect(created.status).toBe(201);
    ids.push(created.json.doc.id);
    const second = await call("POST", "/customEntities", definition([title]));
    expect(second.status).toBe(409);
    expect(second.json.errors[0].message).toContain("already used");
    await served(slug, 200);
  });

  it("records changes and a deletion, and restores the definition with its records", async () => {
    const [id] = ids;
    const record = await call("POST", `/${slug}`, { title: "Kept" });
    expect(record.status).toBe(201);
    expect(
      (await call("PATCH", `/customEntities/${id}`, definition([title])))
        .status,
    ).toBe(200);
    expect((await call("DELETE", `/customEntities/${id}`)).status).toBe(200);

    const entries = await audit(id);
    expect(entries.map((e) => e.action)).toEqual([
      "delete",
      "update",
      "create",
    ]);
    expect(entries[1].details.definitionChanges).toEqual([
      expect.objectContaining({
        path: "isbn",
        change: "removed",
        destructive: true,
      }),
    ]);
    expect(entries[0].details.definition.jsonDefinition.json.fields).toEqual([
      title,
    ]);
    await served(slug, 404);

    const deleted = await call("GET", "/management/v1/entities/deleted");
    expect(deleted.status).toBe(200);
    expect(deleted.json.docs.map((d: any) => d.slug)).toContain(slug);

    const restored = await call(
      "POST",
      `/management/v1/entities/${slug}/restore`,
    );
    expect(restored.status).toBe(201);
    ids.push(restored.json.id);
    expect((await audit(restored.json.id))[0].action).toBe("restore");
    await served(slug, 200);
    const records = await call("GET", `/${slug}`);
    expect(records.json.docs.map((d: any) => d.title)).toEqual(["Kept"]);

    // Already there again: nothing to restore.
    expect(
      (await call("POST", `/management/v1/entities/${slug}/restore`)).status,
    ).toBe(409);
    const after = await call("GET", "/management/v1/entities/deleted");
    expect(after.json.docs.map((d: any) => d.slug)).not.toContain(slug);
  });

  it("leaves removed fields out of answers, filters and sorting", async () => {
    const id = ids[ids.length - 1];
    const block = (fields: object[]) => ({
      name: "body",
      type: "blocks",
      blocks: [{ slug: "quote", fields }],
    });
    const group = (fields: object[]) => ({
      name: "place",
      type: "group",
      fields,
    });
    const [city, zip, words, by] = ["city", "zip", "words", "by"].map(
      (name) => ({ name, type: "text" }),
    );
    const change = async (fields: object[]) =>
      expect(
        (await call("PATCH", `/customEntities/${id}`, definition(fields)))
          .status,
      ).toBe(200);
    /** The definition is live a moment after it is saved. */
    const read = async (path: string, done: (doc: any) => boolean) => {
      for (let i = 0; i < 40; i++) {
        const { json } = await call("GET", path);
        if (json.id && done(json)) return json;
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
      throw new Error(`${path} didn't change`);
    };

    await change([title, isbn, group([city, zip]), block([words, by])]);
    let created: any;
    for (let i = 0; i < 40 && !created?.place?.zip; i++) {
      if (created) await call("DELETE", `/${slug}/${created.id}`);
      await new Promise((resolve) => setTimeout(resolve, 500));
      created = (
        await call("POST", `/${slug}`, {
          title: "Full",
          isbn: "123",
          place: { city: "Turin", zip: "10138" },
          body: [{ blockType: "quote", words: "Hello", by: "Someone" }],
        })
      ).json.doc;
    }
    expect(created).toMatchObject({ isbn: "123", place: { zip: "10138" } });

    await change([title, group([city]), block([words])]);
    const path = `/${slug}/${created.id}`;
    const after = await read(path, (doc) => !("isbn" in doc));
    expect(after.place).toEqual({ city: "Turin" });
    expect(after.body[0]).toMatchObject({ words: "Hello" });
    expect(after.body[0]).not.toHaveProperty("by");

    for (const field of ["isbn", "place.zip", "body.by"]) {
      expect(
        (await call("GET", `/${slug}?where[${field}][exists]=true`)).status,
      ).toBe(400);
    }
    expect((await call("GET", `/${slug}?sort=isbn`)).status).toBe(200);

    // A save doesn't touch the value: it is there again with the field.
    const saved = await call("PATCH", path, { title: "Changed" });
    expect(saved.status).toBe(200);
    expect(saved.json.doc).not.toHaveProperty("isbn");
    await change([title, isbn, group([city, zip]), block([words, by])]);
    const back = await read(path, (doc) => "isbn" in doc);
    expect(back).toMatchObject({ title: "Changed", isbn: "123" });
    await call("DELETE", path);
  }, 90_000);

  it("keeps deleted definitions to admins", async () => {
    expect(
      (await call("GET", "/management/v1/entities/deleted", undefined, null))
        .status,
    ).toBe(401);
  });

  describe("management API", () => {
    const entity = `films-${crypto.randomUUID().substring(0, 8)}`;
    const url = `/management/v1/entities/${entity}`;
    const status = {
      name: "status",
      type: "select",
      options: ["new", "seen"],
    };
    const converged = async () => {
      for (let i = 0; i < 80; i++) {
        const { json } = await call("GET", `${url}/status`);
        if (json.converged) return json;
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
      throw new Error(`${entity} did not converge`);
    };

    afterAll(async () => {
      await call("DELETE", `/${entity}?where[id][exists]=true`);
      await call("DELETE", `${url}?allowDestructive=true`);
    });

    it("checks without saving, then creates and converges", async () => {
      const body = { name: "Films", definition: { fields: [title, status] } };
      const plan = await call("PUT", `${url}?dryRun=true`, body);
      expect(plan.status).toBe(200);
      expect(plan.json).toMatchObject({
        dryRun: true,
        operation: "create",
        destructive: false,
      });
      expect((await call("GET", url)).status).toBe(404);

      const created = await call("PUT", url, body);
      expect(created.status).toBe(201);
      expect(created.json.revision).toBe(plan.json.revision);
      const state = await converged();
      expect(state.revision).toBe(created.json.revision);
      const again = await call("PUT", `${url}?dryRun=true`, body);
      expect(again.json).toMatchObject({ operation: "none", changes: [] });
    }, 60_000);

    it("counts the documents a destructive change affects and asks to confirm", async () => {
      for (const data of [
        { title: "A", status: "new" },
        { title: "B", status: "seen" },
        { title: "C", status: "seen" },
      ]) {
        expect((await call("POST", `/${entity}`, data)).status).toBe(201);
      }
      const body = {
        name: "Films",
        definition: { fields: [title, { ...status, options: ["new"] }] },
      };
      const refused = await call("PUT", url, body);
      expect(refused.status).toBe(409);
      expect(refused.json.errors[0].code).toBe("destructive_change");
      expect(refused.json.plan).toMatchObject({
        documents: 3,
        changes: [{ path: "status", affectedDocuments: 2 }],
      });
      const removed = await call("PUT", `${url}?dryRun=true`, {
        name: "Films",
        definition: { fields: [status] },
      });
      expect(removed.json.changes).toEqual([
        expect.objectContaining({ path: "title", affectedDocuments: 3 }),
      ]);
      expect(
        (await call("PUT", `${url}?allowDestructive=true`, body)).status,
      ).toBe(200);
    }, 60_000);

    it("keeps the published definition in use while a draft is saved", async () => {
      const before = (await call("GET", url)).json;
      const draft = await call("PUT", url, {
        name: "Films",
        status: "draft",
        definition: { fields: [] },
      });
      expect(draft.status).toBe(200);
      const after = (await call("GET", url)).json;
      expect(after.status).toBe("published");
      expect(after.revision).toBe(before.revision);
    });

    it("refuses stale, invalid and duplicate writes", async () => {
      const read = await fetch(`${PAYLOAD_PUBLIC_SERVER_URL}/api${url}`, {
        headers: { Authorization: ADMIN },
      });
      expect(read.headers.get("etag")).toBeTruthy();
      const stale = await fetch(`${PAYLOAD_PUBLIC_SERVER_URL}/api${url}`, {
        method: "DELETE",
        headers: { Authorization: ADMIN, "If-Match": '"other"' },
      });
      expect(stale.status).toBe(412);
      const invalid = await call("PUT", `${url}?dryRun=true`, {
        definition: {
          fields: [title],
          accessByRoles: { read: ["no-such-role"] },
        },
      });
      expect(invalid.status).toBe(400);
      expect(invalid.json.errors[0].message).toContain("no-such-role");
      const mistakes = await call("PUT", `${url}?dryRun=true`, {
        definition: {
          fields: [
            { name: "a", type: "txt" },
            { name: "b", type: "relationship", relationTo: "no-such" },
          ],
        },
      });
      expect(mistakes.status).toBe(400);
      expect(mistakes.json.errors.map((e: any) => e.path)).toEqual([
        "definition.fields.0.type",
        "definition.fields.1.relationTo",
      ]);
      const duplicate = await call("POST", "/management/v1/entities", {
        slug: entity,
        definition: { fields: [title] },
      });
      expect(duplicate.status).toBe(409);
      expect(duplicate.json.errors[0].code).toBe("conflict");
    });

    it("asks to confirm the deletion of an entity with documents", async () => {
      await converged();
      expect((await call("DELETE", url)).status).toBe(409);
      const deleted = await call("DELETE", `${url}?allowDestructive=true`);
      expect(deleted.status).toBe(200);
      expect(deleted.json.deleted).toBe(true);
      await served(entity, 404);
      const restored = await call("POST", `${url}/restore`);
      expect(restored.status).toBe(201);
      await converged();
    }, 60_000);
  });
});
