import { config } from "dotenv";
import crypto from "node:crypto";

config();
const { PAYLOAD_PUBLIC_SERVER_URL, API_KEY } = process.env;
const ADMIN = `api-clients API-Key ${API_KEY}`;
// Rules reach other pods within ACCESS_RULES_REFRESH_INTERVAL_MS (30 s).
const PROPAGATION_MS = 45_000;

const call = async (method: string, path: string, auth: string, body?: unknown) => {
  const res = await fetch(`${PAYLOAD_PUBLIC_SERVER_URL}/api${path}`, {
    method,
    headers: { "Content-Type": "application/json", Authorization: auth },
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

const eventually = async (check: () => Promise<boolean>) => {
  const end = Date.now() + PROPAGATION_MS;
  while (Date.now() < end) {
    if (await check()) {
      return true;
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  return false;
};

describe("collections", () => {
  describe("AccessRules", () => {
    const suffix = crypto.randomUUID().substring(0, 8);
    let clientId: string;
    let editor: string;
    let ruleId: string;
    const tagIds: string[] = [];

    beforeAll(async () => {
      const client = await call("POST", "/api-clients", ADMIN, {
        name: `it-access-rules-${suffix}`,
        roles: ["editor"],
        enabled: true,
      });
      if (client.status >= 299) {
        throw `There was an error: ${client.status}. ${JSON.stringify(client.json)}`;
      }
      clientId = client.json.doc.id;
      const rotated = await call("POST", `/api-clients/${clientId}/rotate`, ADMIN, { graceHours: 0 });
      editor = `api-clients API-Key ${rotated.json.key}`;
    });

    afterAll(async () => {
      if (ruleId) {
        await call("DELETE", `/access-rules/${ruleId}`, ADMIN);
      }
      for (const id of tagIds) {
        await call("DELETE", `/tags/${id}`, ADMIN);
      }
      if (clientId) {
        await call("DELETE", `/api-clients/${clientId}`, ADMIN);
      }
    });

    it("shows the permissions matrix to admins only", async () => {
      const matrix = await call("GET", "/admin/permissions?collection=tags&role=editor", ADMIN);
      expect(matrix.status).toBe(200);
      expect(matrix.json.collections[0].operations.create.editor.result).toBe("allowed");
      const refused = await call("GET", "/admin/permissions", editor);
      expect(refused.status).toBe(403);
    });

    it("restricts an API client by role, never admins, and lifts the restriction when the rule goes", async () => {
      const before = await call("POST", "/tags", editor, { name: `it-tag-${suffix}-1` });
      expect(before.status).toBe(201);
      tagIds.push(before.json.doc.id);

      const rule = await call("POST", "/access-rules", ADMIN, {
        description: `Integration test ${suffix}`,
        collectionSlug: "tags",
        operation: "create",
        roles: ["editor"],
        effect: "deny",
      });
      expect(rule.status).toBe(201);
      ruleId = rule.json.doc.id;

      expect(
        await eventually(async () => (await call("POST", "/tags", editor, { name: `it-tag-${suffix}-x` })).status === 403),
      ).toBe(true);
      const admin = await call("POST", "/tags", ADMIN, { name: `it-tag-${suffix}-2` });
      expect(admin.status).toBe(201);
      tagIds.push(admin.json.doc.id);

      expect((await call("DELETE", `/access-rules/${ruleId}`, ADMIN)).status).toBe(200);
      ruleId = undefined;
      let after: { status: number; json: any };
      expect(
        await eventually(async () => {
          after = await call("POST", "/tags", editor, { name: `it-tag-${suffix}-3` });
          return after.status === 201;
        }),
      ).toBe(true);
      tagIds.push(after.json.doc.id);
    }, PROPAGATION_MS * 3);

    it("refuses rules on protected collections", async () => {
      const refused = await call("POST", "/access-rules", ADMIN, {
        description: `Integration test ${suffix} (refused)`,
        collectionSlug: "users",
        operation: "read",
        effect: "deny",
      });
      expect(refused.status).toBe(400);
    });
  });
});
