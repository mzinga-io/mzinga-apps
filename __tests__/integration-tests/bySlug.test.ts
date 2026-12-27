import { config } from "dotenv";
import crypto from "node:crypto";

config();
const { PAYLOAD_PUBLIC_SERVER_URL, API_KEY } = process.env;

const call = async (
  method: string,
  path: string,
  { body, anonymous }: { body?: unknown; anonymous?: boolean } = {},
) => {
  const res = await fetch(`${PAYLOAD_PUBLIC_SERVER_URL}/api${path}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(anonymous ? {} : { Authorization: `api-clients API-Key ${API_KEY}` }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return {
    status: res.status,
    json: text.startsWith("{") ? JSON.parse(text) : text,
  };
};

describe("byslug", () => {
  const created: string[] = [];
  const create = async (values: Record<string, unknown>) => {
    const slug = `story-${crypto.randomUUID()}`;
    const { status, json } = await call("POST", "/stories", {
      body: {
        title: slug,
        slug,
        summary: slug,
        publishDate: "2020-01-01T00:00:00.000Z",
        isPrivate: false,
        _status: "published",
        body: [
          {
            blockType: "content",
            columns: [
              {
                width: "full",
                alignment: "left",
                richText: [{ children: [{ text: "Text" }] }],
              },
            ],
          },
        ],
        ...values,
      },
    });
    expect(status).toBe(201);
    created.push(json.doc.id);
    return slug;
  };
  const read = (slug: string, anonymous: boolean) =>
    call("GET", `/stories/byslug/${slug}`, { anonymous });

  afterAll(async () => {
    for (const id of created) {
      await call("DELETE", `/stories/${id}`);
    }
  });

  it("gives everyone a published story", async () => {
    const slug = await create({});
    const { status, json } = await read(slug, true);
    expect(status).toBe(200);
    expect(json.slug).toBe(slug);
  });

  it.each([
    ["unpublished", { _status: "draft" }],
    ["private", { isPrivate: true }],
    ["scheduled", { publishDate: "2099-01-01T00:00:00.000Z" }],
  ])("gives %s stories to logged-in callers only", async (_, values) => {
    const slug = await create(values);
    expect((await read(slug, true)).status).toBe(404);
    expect((await read(slug, false)).status).toBe(200);
  });
});
