import { config } from "dotenv";
import crypto from "node:crypto";

config();
const { PAYLOAD_PUBLIC_SERVER_URL, API_KEY } = process.env;
const ADMIN = `api-clients API-Key ${API_KEY}`;

const call = async (method: string, path: string, body?: unknown) => {
  const res = await fetch(`${PAYLOAD_PUBLIC_SERVER_URL}/api${path}`, {
    method,
    headers: { "Content-Type": "application/json", Authorization: ADMIN },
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

const entriesFor = async (roleId: string) => {
  const { status, json } = await call(
    "GET",
    `/management/v1/audit-log?collection=roles&documentId=${roleId}&limit=20`,
  );
  expect(status).toBe(200);
  return json.docs as { id: string; action: string; changes: any[] }[];
};

describe("audit log (AO1)", () => {
  const roleId = `audit-${crypto.randomUUID().substring(0, 8)}`;

  afterAll(async () => {
    await call("DELETE", `/roles/${roleId}`);
  });

  it("records changes to an administration collection", async () => {
    expect(
      (await call("POST", "/roles", { id: roleId, label: "Audit test" }))
        .status,
    ).toBe(201);
    expect(
      (await call("PATCH", `/roles/${roleId}`, { label: "Audit test 2" }))
        .status,
    ).toBe(200);
    expect((await call("DELETE", `/roles/${roleId}`)).status).toBe(200);

    const entries = await entriesFor(roleId);
    expect(entries.map((e) => e.action)).toEqual([
      "delete",
      "update",
      "create",
    ]);
    expect(entries[1].changes).toEqual([
      { field: "label", from: "Audit test", to: "Audit test 2" },
    ]);
  });

  it("can't be written through the API, admins included", async () => {
    const [entry] = await entriesFor(roleId);
    expect(
      (await call("POST", "/audit-log", { action: "forged" })).status,
    ).toBe(403);
    expect(
      (await call("PATCH", `/audit-log/${entry.id}`, { action: "forged" }))
        .status,
    ).toBe(403);
    expect((await call("DELETE", `/audit-log/${entry.id}`)).status).toBe(403);
    const { json } = await call("GET", `/management/v1/audit-log/${entry.id}`);
    expect(json.action).toBe(entry.action);
  });
});
