import { config } from "dotenv";
import crypto from "node:crypto";

config();
const { PAYLOAD_PUBLIC_SERVER_URL, API_KEY } = process.env;

const call = async (method: string, path: string, body?: unknown) => {
  const res = await fetch(`${PAYLOAD_PUBLIC_SERVER_URL}/api${path}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      Authorization: `api-clients API-Key ${API_KEY}`,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, json: await res.json() };
};

describe("roles", () => {
  it("can be used as soon as they are created, and not after they are deleted", async () => {
    const id = `role-${crypto.randomUUID().substring(0, 8)}`;
    const user = () => ({
      email: `${crypto.randomUUID()}@example.com`,
      password: `A1${crypto.randomUUID()}`,
      firstName: "New",
      lastName: "Role",
      roles: [id],
    });

    expect((await call("POST", "/roles", { id, label: id })).status).toBe(201);
    const created = await call("POST", "/users", user());
    expect(created.json.errors).toBeUndefined();
    expect(created.status).toBe(201);

    await call("DELETE", `/users/${created.json.doc.id}`);
    expect((await call("DELETE", `/roles/${id}`)).status).toBe(200);
    expect((await call("POST", "/users", user())).status).toBe(400);
  });
});
