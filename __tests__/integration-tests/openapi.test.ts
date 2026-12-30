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
  return { status: res.status, json: await res.json() };
};

/** Waits until the admin's description has the path: custom entities are registered live. */
const described = async (path: string) => {
  for (let i = 0; i < 40; i++) {
    const { json } = await call("GET", "/openapi.json");
    if (json.paths?.[path]) return json;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`${path} was never described`);
};

describe("GET /api/openapi.json", () => {
  const suffix = crypto.randomUUID().substring(0, 8);
  const slug = `items-${suffix}`;
  const role = `limited-${suffix}`;
  const email = `${role}@example.com`;
  // Keeps the rules for passwords.
  const password = `A1${crypto.randomUUID()}`;
  const cleanUp: string[] = [];

  const create = async (path: string, body: unknown) => {
    const { json, status } = await call("POST", path, body);
    expect([path, status, json.errors]).toEqual([path, 201, undefined]);
    cleanUp.unshift(`${path}/${json.doc.id}`);
  };

  beforeAll(async () => {
    await create("/roles", { id: role, label: role });
    await create("/users", {
      email,
      password,
      firstName: "Limited",
      lastName: "User",
      roles: [role],
    });
    await create("/customEntities", {
      name: slug,
      slug,
      jsonDefinition: {
        kind: "collection",
        json: {
          custom: { externalIdField: "sku" },
          fields: [
            { name: "sku", type: "text", required: true },
            { name: "price", type: "number" },
          ],
        },
      },
      _status: "published",
    });
  });

  afterAll(async () => {
    for (const path of cleanUp) await call("DELETE", path);
  });

  it("needs a login", async () => {
    expect((await call("GET", "/openapi.json", undefined, null)).status).toBe(
      401,
    );
  });

  it("describes custom entities without a restart, with their upsert endpoint", async () => {
    const document = await described(`/${slug}`);
    const post = document.paths[`/${slug}`].post;
    const name = post.requestBody.content["application/json"].schema.$ref
      .split("/")
      .pop();
    expect(document.components.schemas[name]).toMatchObject({
      required: ["sku"],
      properties: { sku: { type: "string" }, price: { type: "number" } },
    });
    expect(document.paths[`/${slug}/upsert`].post.operationId).toBe(
      `${slug}_upsert`,
    );
  });

  it("shows each caller only what they can reach", async () => {
    const admin = await described(`/${slug}`);
    expect(admin.paths).toHaveProperty(["/api-clients"]);

    const login = await call("POST", "/users/login", { email, password }, null);
    const { json, status } = await call(
      "GET",
      "/openapi.json",
      undefined,
      `JWT ${login.json.token}`,
    );
    expect(status).toBe(200);
    expect(json.paths).toHaveProperty(["/stories"]);
    expect(json.paths["/stories"]).not.toHaveProperty("post");
    for (const path of ["/roles", "/api-clients", "/customEntities"]) {
      expect(json.paths[path]?.post).toBeUndefined();
    }
  });
});
