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

  it("keeps deleted definitions to admins", async () => {
    expect(
      (await call("GET", "/management/v1/entities/deleted", undefined, null))
        .status,
    ).toBe(401);
  });
});
