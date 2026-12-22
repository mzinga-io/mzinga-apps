jest.mock("../../../src/components/fields/ApiClientKeyField", () => ({
  __esModule: true,
  default: () => null,
}));

import ApiClients from "../../../src/collections/ApiClients";
import { ByField } from "../../../src/fields/ByField";
import { OwnerField } from "../../../src/fields/OwnerField";
import {
  API_CLIENT_STRATEGY_ID,
  ApiClientKeyStrategy,
  ApiClientKeys,
  KEY_WRITE_CONTEXT,
  MAX_GRACE_HOURS,
} from "../../../src/utils/ApiClientKeys";
import { MigrateUserApiKeys } from "../../../src/scripts/migrateUserApiKeys";

const SECRET = "test-secret";
const admin = { id: "a1", roles: ["admin"], collection: "users" };
const editor = { id: "e1", roles: ["editor"], collection: "users" };
const field = (name: string) =>
  ApiClients.fields.find((f: any) => f.name === name) as any;

const res = () => {
  const r: any = { headers: {} };
  r.set = jest.fn((k, v) => {
    r.headers[k] = v;
    return r;
  });
  r.status = jest.fn((code) => {
    r.statusCode = code;
    return r;
  });
  r.json = jest.fn((body) => {
    r.body = body;
    return r;
  });
  return r;
};

const endpoint = (path: string) =>
  (ApiClients.endpoints as any[]).find((e) => e.path === path).handler;

describe("utils", () => {
  describe("ApiClientKeys", () => {
    it("generates 256-bit keys with a recognisable prefix", () => {
      const a = ApiClientKeys.Generate();
      const b = ApiClientKeys.Generate();
      expect(a).toMatch(/^mzk_[A-Za-z0-9_-]{43}$/);
      expect(a).not.toBe(b);
    });
    it("indexes keys with HMAC-SHA256 of the secret", () => {
      const index = ApiClientKeys.Index("mzk_abc", SECRET);
      expect(index).toMatch(/^[0-9a-f]{64}$/);
      expect(index).toBe(ApiClientKeys.Index("mzk_abc", SECRET));
      expect(index).not.toBe(ApiClientKeys.Index("mzk_abc", "other"));
    });
    it("shows a short prefix only", () => {
      expect(ApiClientKeys.Prefix("mzk_ABCDEFGHIJ")).toBe("mzk_ABCDEF");
      expect(ApiClientKeys.Prefix("3f0c2a1e-9b7d-4c55")).toBe("3f0c…");
    });
    it("clamps the grace period", () => {
      expect(ApiClientKeys.GraceHours(undefined)).toBe(24);
      expect(ApiClientKeys.GraceHours(0)).toBe(0);
      expect(ApiClientKeys.GraceHours(-3)).toBe(0);
      expect(ApiClientKeys.GraceHours("abc")).toBe(0);
      expect(ApiClientKeys.GraceHours(10_000)).toBe(MAX_GRACE_HOURS);
    });
    it("keeps the previous key only when there was one and grace > 0", () => {
      const now = new Date("2026-12-08T10:00:00Z");
      const first = ApiClientKeys.RotationData({ id: "c" }, "mzk_1", SECRET, 24, now);
      expect(first.previousKeyIndex).toBeNull();
      const second = ApiClientKeys.RotationData(
        { id: "c", keyIndex: first.keyIndex },
        "mzk_2",
        SECRET,
        2,
        now,
      );
      expect(second.previousKeyIndex).toBe(first.keyIndex);
      expect(second.previousKeyValidUntil).toBe("2026-12-08T12:00:00.000Z");
      const third = ApiClientKeys.RotationData(
        { id: "c", keyIndex: second.keyIndex },
        "mzk_3",
        SECRET,
        0,
        now,
      );
      expect(third.previousKeyIndex).toBeNull();
    });
    it("refuses disabled and expired clients", () => {
      const now = new Date("2026-12-08T10:00:00Z");
      expect(ApiClientKeys.Refusal({ id: "c" }, now)).toBeUndefined();
      expect(ApiClientKeys.Refusal({ id: "c", enabled: false }, now)).toBe("disabled");
      expect(
        ApiClientKeys.Refusal({ id: "c", expiresAt: "2026-12-08T09:59:59Z" }, now),
      ).toBe("expired");
      expect(
        ApiClientKeys.Refusal({ id: "c", expiresAt: "2026-12-09T00:00:00Z" }, now),
      ).toBeUndefined();
    });

    describe("Resolve", () => {
      const payloadWith = (docs: any[]) => ({
        secret: SECRET,
        find: jest.fn(async () => ({ docs })),
        db: { updateOne: jest.fn(async () => undefined) },
      });
      it("looks up the current or the still-valid previous key", async () => {
        const payload = payloadWith([{ id: "c1" }]);
        const now = new Date("2026-12-08T10:00:00Z");
        const doc = await ApiClientKeys.Resolve(payload, "mzk_aaaaaaaaaaaaaaaa", now);
        expect(doc).toEqual({ id: "c1" });
        const index = ApiClientKeys.Index("mzk_aaaaaaaaaaaaaaaa", SECRET);
        expect(payload.find).toHaveBeenCalledWith(
          expect.objectContaining({
            collection: "api-clients",
            overrideAccess: true,
            where: {
              or: [
                { keyIndex: { equals: index } },
                {
                  and: [
                    { previousKeyIndex: { equals: index } },
                    { previousKeyValidUntil: { greater_than: now.toISOString() } },
                  ],
                },
              ],
            },
          }),
        );
      });
      it("ignores short values without a query", async () => {
        const payload = payloadWith([{ id: "c1" }]);
        expect(await ApiClientKeys.Resolve(payload, "short")).toBeUndefined();
        expect(payload.find).not.toHaveBeenCalled();
      });
      it("refuses a disabled client", async () => {
        const payload = payloadWith([{ id: "c1", enabled: false }]);
        expect(
          await ApiClientKeys.Resolve(payload, "mzk_aaaaaaaaaaaaaaaa"),
        ).toBeUndefined();
      });
      it("records the last use at most once a minute, without hooks", async () => {
        const now = new Date("2026-12-08T10:00:00Z");
        const recent = payloadWith([
          { id: "c1", lastUsedAt: "2026-12-08T09:59:30Z" },
        ]);
        await ApiClientKeys.Resolve(recent, "mzk_aaaaaaaaaaaaaaaa", now);
        expect(recent.db.updateOne).not.toHaveBeenCalled();
        const stale = payloadWith([
          { id: "c1", lastUsedAt: "2026-12-08T09:58:00Z" },
        ]);
        await ApiClientKeys.Resolve(stale, "mzk_aaaaaaaaaaaaaaaa", now);
        expect(stale.db.updateOne).toHaveBeenCalledWith({
          collection: "api-clients",
          id: "c1",
          data: { lastUsedAt: now.toISOString() },
        });
      });
    });

    describe("ResolveServiceAccount", () => {
      const payloadWith = (docs: any[]) => ({
        secret: SECRET,
        find: jest.fn(async () => ({ docs })),
        db: { updateOne: jest.fn(async () => undefined) },
      });
      const ISS = "https://idp.example.com/realms/mzinga";
      it("matches issuer (without trailing slash) and subject", async () => {
        const payload = payloadWith([{ id: "c1", roles: ["integration"] }]);
        const doc = await ApiClientKeys.ResolveServiceAccount(payload, `${ISS}/`, "sa-1");
        expect(doc).toEqual({ id: "c1", roles: ["integration"] });
        expect(payload.find).toHaveBeenCalledWith(
          expect.objectContaining({
            collection: "api-clients",
            overrideAccess: true,
            where: {
              and: [
                { oidcIssuer: { equals: ISS } },
                { oidcSubject: { equals: "sa-1" } },
              ],
            },
          }),
        );
      });
      it("needs both claims, without a query otherwise", async () => {
        const payload = payloadWith([{ id: "c1" }]);
        expect(await ApiClientKeys.ResolveServiceAccount(payload, ISS, undefined)).toBeUndefined();
        expect(await ApiClientKeys.ResolveServiceAccount(payload, "", "sa-1")).toBeUndefined();
        expect(payload.find).not.toHaveBeenCalled();
      });
      it("refuses unknown, ambiguous, disabled and expired clients", async () => {
        const now = new Date("2026-12-08T10:00:00Z");
        for (const docs of [
          [],
          [{ id: "c1" }, { id: "c2" }],
          [{ id: "c1", enabled: false }],
          [{ id: "c1", expiresAt: "2026-12-08T09:00:00Z" }],
        ]) {
          expect(
            await ApiClientKeys.ResolveServiceAccount(payloadWith(docs), ISS, "sa-1", now),
          ).toBeUndefined();
        }
      });
    });

    describe("ApiClientKeyStrategy", () => {
      const run = (payload: any, authorization?: string) =>
        new Promise<{ result: string; user?: any }>((resolve) => {
          const strategy = new ApiClientKeyStrategy(payload);
          strategy.success = (user) => resolve({ result: "success", user });
          strategy.fail = () => resolve({ result: "fail" });
          strategy.authenticate({ headers: { authorization } });
        });
      const payload = {
        secret: SECRET,
        find: jest.fn(async () => ({
          docs: [
            { id: "c1", roles: ["integration"], keyIndex: "h1", previousKeyIndex: "h0" },
          ],
        })),
        db: { updateOne: jest.fn(async () => undefined) },
      };
      it("passes on requests without its header", async () => {
        expect((await run(payload)).result).toBe("fail");
        expect((await run(payload, "users API-Key x")).result).toBe("fail");
        expect((await run(payload, "JWT x")).result).toBe("fail");
      });
      it("authenticates the client, without its key hashes", async () => {
        const { result, user } = await run(
          payload,
          "api-clients API-Key mzk_aaaaaaaaaaaaaaaa",
        );
        expect(result).toBe("success");
        expect(user).toEqual({
          id: "c1",
          roles: ["integration"],
          collection: "api-clients",
          _strategy: API_CLIENT_STRATEGY_ID,
        });
      });
      it("fails closed when the lookup throws", async () => {
        const broken = { ...payload, find: jest.fn(async () => { throw new Error("db down"); }) };
        expect(
          (await run(broken, "api-clients API-Key mzk_aaaaaaaaaaaaaaaa")).result,
        ).toBe("fail");
      });
    });
  });
});

describe("collections", () => {
  describe("ApiClients", () => {
    it("has no password login and its own key strategy", () => {
      expect(ApiClients.auth).toMatchObject({ disableLocalStrategy: true });
      expect((ApiClients.auth as any).useAPIKey).toBeUndefined();
      expect((ApiClients.auth as any).strategies[0].name).toBe("key");
    });
    it("never opens the backoffice", () => {
      expect(ApiClients.access.admin({ req: { user: admin } } as any)).toBe(false);
    });
    it("links an OIDC service account by issuer and subject, both or neither", () => {
      const flat = (fields: any[]): any[] =>
        fields.flatMap((f) => (f.fields ? flat(f.fields) : [f]));
      const all = flat(ApiClients.fields);
      const issuer = all.find((f) => f.name === "oidcIssuer");
      const subject = all.find((f) => f.name === "oidcSubject");
      expect(issuer.hooks.beforeValidate[0]({ value: " https://idp.example.com/ " })).toBe(
        "https://idp.example.com",
      );
      expect(issuer.hooks.beforeValidate[0]({ value: " " })).toBeNull();
      expect(subject.validate("sa-1", { siblingData: { oidcIssuer: "https://idp" } })).toBe(true);
      expect(subject.validate(null, { siblingData: {} })).toBe(true);
      expect(subject.validate(null, { siblingData: { oidcIssuer: "https://idp" } })).toMatch(
        /both/,
      );
      expect(subject.validate("sa-1", { siblingData: {} })).toMatch(/both/);
    });
    it("admins manage clients; a client reads only itself", () => {
      for (const op of ["create", "update", "delete"]) {
        expect(ApiClients.access[op]({ req: { user: admin } })).toBe(true);
        expect(ApiClients.access[op]({ req: { user: editor } })).toBeFalsy();
      }
      const read = ApiClients.access.read as any;
      expect(read({ req: { user: admin } })).toBe(true);
      expect(read({ req: { user: editor } })).toBe(false);
      expect(
        read({ req: { user: { id: "c1", roles: ["integration"], collection: "api-clients" } } }),
      ).toEqual({ id: { equals: "c1" } });
    });
    it.each([
      "keyIndex",
      "previousKeyIndex",
      "keyPrefix",
      "keyCreatedAt",
      "previousKeyValidUntil",
      "lastUsedAt",
      "createdBy",
    ])("%s can't be written through the API", (name) => {
      expect(field(name).access.create()).toBe(false);
      expect(field(name).access.update()).toBe(false);
    });
    it("hides the key hashes", () => {
      expect(field("keyIndex").hidden).toBe(true);
      expect(field("previousKeyIndex").hidden).toBe(true);
    });
    it("defaults to the integration role, never populated", () => {
      const roles = field("roles");
      expect(roles.defaultValue()).toEqual(["integration"]);
      expect(roles.maxDepth).toBe(0);
      expect(roles.relationTo).toBe("roles");
    });
    it("records which user created the client", () => {
      const hook = ApiClients.hooks.beforeChange[0] as any;
      expect(hook({ data: { name: "x" }, operation: "create", req: { user: admin } }))
        .toEqual({ name: "x", createdBy: "a1" });
      expect(
        hook({ data: { name: "x" }, operation: "create", req: { user: { id: "c1", collection: "api-clients" } } }),
      ).toEqual({ name: "x" });
    });

    describe("rotate endpoint", () => {
      const rotate = endpoint("/:id/rotate");
      const payload = (doc: any) => ({
        secret: SECRET,
        findByID: jest.fn(async () => doc),
        update: jest.fn(async () => doc),
      });
      it("refuses non-admins and anonymous callers", async () => {
        const r1 = res();
        await rotate({ user: editor, params: { id: "c1" }, payload: payload({}) }, r1);
        expect(r1.statusCode).toBe(403);
        const r2 = res();
        await rotate({ params: { id: "c1" }, payload: payload({}) }, r2);
        expect(r2.statusCode).toBe(401);
      });
      it("returns 404 for an unknown client", async () => {
        const r = res();
        await rotate({ user: admin, params: { id: "x" }, payload: payload(null) }, r);
        expect(r.statusCode).toBe(404);
      });
      it("stores only the hash and returns the key once", async () => {
        const p = payload({ id: "c1", keyIndex: "old" });
        const r = res();
        await rotate(
          { user: admin, params: { id: "c1" }, payload: p, body: { graceHours: 1 } },
          r,
        );
        expect(r.statusCode).toBe(200);
        expect(r.headers["Cache-Control"]).toBe("no-store");
        const { key } = r.body;
        const update = p.update.mock.calls[0][0];
        expect(update.context).toEqual({ [KEY_WRITE_CONTEXT]: true });
        expect(update.data.keyIndex).toBe(ApiClientKeys.Index(key, SECRET));
        expect(update.data.previousKeyIndex).toBe("old");
        expect(JSON.stringify(update.data)).not.toContain(key);
      });
    });

    describe("revoke endpoint", () => {
      it("clears both keys", async () => {
        const revoke = endpoint("/:id/revoke");
        const update = jest.fn(async () => ({}));
        const r = res();
        await revoke({ user: admin, params: { id: "c1" }, payload: { update } }, r);
        expect(r.statusCode).toBe(200);
        expect(update.mock.calls[0][0].data).toMatchObject({
          keyIndex: null,
          previousKeyIndex: null,
          previousKeyValidUntil: null,
        });
      });
    });
  });

  describe("people-only defaults", () => {
    const client = { id: "c1", collection: "api-clients" };
    it("owner and by default to the user, not to an API client", () => {
      const owner = OwnerField.Get() as any;
      const by = ByField.Get() as any;
      expect(owner.defaultValue({ user: { id: "u1", collection: "users" } })).toBe("u1");
      expect(owner.defaultValue({ user: client })).toBeUndefined();
      expect(by.defaultValue({ user: { id: "u1" } })).toBe("u1");
      expect(by.defaultValue({ user: client })).toBeUndefined();
    });
  });
});

describe("scripts", () => {
  describe("MigrateUserApiKeys", () => {
    const makePayload = () => {
      const created: any[] = [];
      const updated: any[] = [];
      const p: any = {
        secret: SECRET,
        collections: {},
        created,
        updated,
        find: jest.fn(async ({ collection, where }) => {
          if (collection === "users") {
            return {
              docs: [
                { id: "u1", email: "bot@example.com", roles: ["editor", "gone"], apiKey: "3f0c2a1e-9b7d-4c55-8a10-6e2f4b9d7c31" },
                { id: "u2", email: "empty@example.com", roles: ["admin"] },
              ],
            };
          }
          const exists = created.some((c) => c.name === where?.name?.equals);
          return { totalDocs: exists ? 1 : 0, docs: [] };
        }),
        create: jest.fn(async ({ data }) => created.push(data)),
        update: jest.fn(async (args) => updated.push(args)),
      };
      return p;
    };
    it("dry run changes nothing", async () => {
      const p = makePayload();
      const plan = await MigrateUserApiKeys(p, { apply: false, disableUserKeys: false });
      expect(plan).toEqual([
        expect.objectContaining({
          clientName: "user:bot@example.com",
          roles: ["editor"],
          droppedRoles: ["gone"],
          status: "create",
        }),
      ]);
      expect(p.create).not.toHaveBeenCalled();
    });
    it("creates a client with the same key, then skips it", async () => {
      const p = makePayload();
      await MigrateUserApiKeys(p, { apply: true, disableUserKeys: true });
      expect(p.created).toHaveLength(1);
      const data = p.created[0];
      expect(data.keyIndex).toBe(
        ApiClientKeys.Index("3f0c2a1e-9b7d-4c55-8a10-6e2f4b9d7c31", SECRET),
      );
      expect(JSON.stringify(data)).not.toContain("3f0c2a1e-9b7d");
      expect(data.roles).toEqual(["editor"]);
      expect(p.updated[0]).toMatchObject({ id: "u1", data: { enableAPIKey: false } });
      const again = await MigrateUserApiKeys(p, { apply: true, disableUserKeys: false });
      expect(again[0].status).toBe("exists");
      expect(p.created).toHaveLength(1);
    });
  });
});
