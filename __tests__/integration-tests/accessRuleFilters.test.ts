import { config } from "dotenv";
import crypto from "node:crypto";
import {
  FILTER_DOCUMENTS,
  FILTER_FIELDS,
  FILTERS,
  WRONG_FILTERS,
} from "../../src/help/pages/AccessRuleFilters";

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
  // A collection that isn't registered yet answers with an HTML page.
  const json = (await res.json().catch(() => undefined)) as any;
  return { status: res.status, json };
};

/** `where[or][0][country][equals]=ch` */
const asQuery = (value: unknown, path = "where"): string[] =>
  value && typeof value === "object"
    ? Object.entries(value).flatMap(([key, inner]) =>
        asQuery(inner, `${path}[${key}]`),
      )
    : [`${encodeURIComponent(path)}=${encodeURIComponent(String(value))}`];

/** The help page of access rules says what each filter leaves. */
describe("filters in the help of access rules", () => {
  const slug = `filters-${crypto.randomUUID().substring(0, 8)}`;
  let id: string;

  beforeAll(async () => {
    const created = await call("POST", "/customEntities", {
      name: slug,
      slug,
      jsonDefinition: {
        kind: "collection",
        json: {
          admin: { useAsTitle: "name" },
          versions: { drafts: true },
          fields: FILTER_FIELDS,
        },
      },
      _status: "published",
    });
    expect(created.status).toBe(201);
    id = created.json.doc.id;
    for (let i = 0; i < 40; i++) {
      if ((await call("GET", `/${slug}?limit=1`)).status === 200) break;
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    for (const doc of FILTER_DOCUMENTS) {
      const { status } = await call("POST", `/${slug}`, doc);
      expect(status).toBe(201);
    }
  }, 40_000);

  afterAll(async () => {
    await call("DELETE", `/${slug}?where[id][exists]=true`);
    await call("DELETE", `/customEntities/${id}`);
  });

  /** Several conditions side by side: each of them counts. */
  const SIDE_BY_SIDE: [unknown, string[]][] = [
    [{ price: { greater_than: 100, less_than: 200 } }, ["Offer"]],
    [
      {
        name: { like: "c" },
        and: [{ country: { equals: "it" } }],
      },
      ["Price list"],
    ],
  ];

  it.each([...Object.values(FILTERS).flat(), ...SIDE_BY_SIDE])(
    "%j leaves %j",
    async (where, names) => {
      const { json } = await call(
        "GET",
        `/${slug}?limit=20&${asQuery(where).join("&")}`,
      );
      expect(json.docs.map((d: any) => d.name).sort()).toEqual(
        [...names].sort(),
      );
    },
  );

  const rule = (where: unknown) => ({
    description: `Integration test ${slug}`,
    collectionSlug: slug,
    operation: "read",
    roles: ["public"],
    effect: "filter",
    enabled: true,
    where,
  });
  it.each(WRONG_FILTERS)(
    "%j is refused in a rule (%s)",
    async (wrong, _why, right) => {
      const refused = await call("POST", "/access-rules/preview", rule(wrong));
      expect(refused.status).toBe(400);
      const fine = await call("POST", "/access-rules/preview", rule(right));
      expect(fine.status).toBe(200);
    },
  );
});
