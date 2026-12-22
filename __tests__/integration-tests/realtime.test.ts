import { config } from "dotenv";
import { io, type Socket } from "socket.io-client";

config();
// The backoffice process (writes), a process with MZINGA_MODE=realtime and one with
// MZINGA_MODE=api, all on the same database. Without the last two the tests are skipped
// (the deployed e2e environment runs only the backoffice and API images).
const { PAYLOAD_PUBLIC_SERVER_URL, API_KEY, REALTIME_URL, API_MODE_URL } =
  process.env;
const ADMIN = `api-clients API-Key ${API_KEY}`;
const run = REALTIME_URL && API_MODE_URL ? describe : describe.skip;
// The service reads each change REALTIME_READ_DELAY_MS (2 s by default) after it arrives,
// and some tests wait for several changes in a row.
jest.setTimeout(30_000);

const call = async (method: string, path: string, body?: unknown) => {
  const res = await fetch(`${PAYLOAD_PUBLIC_SERVER_URL}/api${path}`, {
    method,
    headers: { "Content-Type": "application/json", Authorization: ADMIN },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return {
    status: res.status,
    json: (await res.json().catch(() => null)) as any,
  };
};

type Client = { socket: Socket; events: { event: string; data: any }[] };

const connect = (auth: Record<string, string> = {}): Promise<Client> =>
  new Promise((resolve, reject) => {
    const socket = io(REALTIME_URL, {
      auth,
      transports: ["websocket"],
      reconnection: false,
    });
    const events: Client["events"] = [];
    socket.onAny((event, data) => events.push({ event, data }));
    socket.on("connect", () => resolve({ socket, events }));
    socket.on("connect_error", (error) => reject(error));
  });

const seen = (client: Client, event: string, id: string) =>
  client.events.some((e) => e.event === event && e.data?.id === id);

/** Waits for an event; changes go through the change stream, so they arrive a little later. */
const waitFor = async (
  client: Client,
  event: string,
  id: string,
  timeoutMs = 15000,
) => {
  const until = Date.now() + timeoutMs;
  while (!seen(client, event, id)) {
    if (Date.now() > until) throw new Error(`no ${event} for ${id}`);
    await new Promise((r) => setTimeout(r, 100));
  }
};

run("real-time mode (RT1)", () => {
  const clients: Client[] = [];
  const created: string[] = [];
  let anonymous: Client;
  let admin: Client;
  const past = () => new Date(Date.now() - 60_000).toJSON();
  const createAlert = async (
    title: string,
    isPrivate: boolean,
    publishDate = past(),
  ) => {
    const { status, json } = await call("POST", "/alerts", {
      title,
      content: "realtime test",
      publishDate,
      isPrivate,
    });
    expect(status).toBe(201);
    created.push(json.doc.id);
    return json.doc.id as string;
  };

  beforeAll(async () => {
    anonymous = await connect();
    admin = await connect({ token: ADMIN });
    clients.push(anonymous, admin);
  });

  afterAll(async () => {
    for (const client of clients) client.socket.close();
    for (const id of created) await call("DELETE", `/alerts/${id}`);
  });

  it("refuses an invalid credential", async () => {
    await expect(connect({ token: "JWT not-a-token" })).rejects.toThrow(
      "unauthorized",
    );
  });

  it("subscribes to what the audience can read", async () => {
    expect(
      await anonymous.socket.emitWithAck("subscribe", [
        "alerts",
        "users",
        "no-such-collection",
      ]),
    ).toEqual({
      subscribed: ["alerts"],
      refused: [
        { collection: "users", reason: "forbidden" },
        { collection: "no-such-collection", reason: "not found" },
      ],
    });
    expect(
      await admin.socket.emitWithAck("subscribe", ["alerts", "users"]),
    ).toEqual({
      subscribed: ["alerts", "users"],
      refused: [],
    });
  });

  it("sends anonymous sockets only what an anonymous request sees", async () => {
    const privateId = await createAlert("realtime private", true);
    const publicId = await createAlert("realtime public", false);
    await waitFor(anonymous, "alerts", publicId);
    await waitFor(admin, "alerts", publicId);
    await waitFor(admin, "alerts", privateId);
    expect(seen(anonymous, "alerts", privateId)).toBe(false);

    const doc = anonymous.events.find(
      (e) => e.event === "alerts" && e.data.id === publicId,
    )?.data;
    expect(doc).toMatchObject({ id: publicId, title: "realtime public" });
    expect(doc._id).toBeUndefined();
  });

  it("sends a delete to those who saw the document, and only to them", async () => {
    const publicId = await createAlert("realtime turns private", false);
    const privateId = await createAlert("realtime private, deleted", true);
    await waitFor(anonymous, "alerts", publicId);
    await waitFor(admin, "alerts", privateId);

    // No longer visible to anonymous: a delete for anonymous, an update for admin.
    expect(
      (await call("PATCH", `/alerts/${publicId}`, { isPrivate: true })).status,
    ).toBe(200);
    await waitFor(anonymous, "alerts:delete", publicId);

    expect((await call("DELETE", `/alerts/${privateId}`)).status).toBe(200);
    created.splice(created.indexOf(privateId), 1);
    await waitFor(admin, "alerts:delete", privateId);
    expect(seen(anonymous, "alerts:delete", privateId)).toBe(false);
  });

  it("announces a document to anonymous sockets when its publish date passes", async () => {
    const publishAt = Date.now() + 6_000;
    const id = await createAlert(
      "realtime scheduled",
      false,
      new Date(publishAt).toJSON(),
    );
    await waitFor(admin, "alerts", id);
    expect(seen(anonymous, "alerts", id)).toBe(false);
    await waitFor(anonymous, "alerts", id, 20_000);
    expect(Date.now()).toBeGreaterThanOrEqual(publishAt);
    // Only once for those who already had it.
    expect(
      admin.events.filter((e) => e.event === "alerts" && e.data?.id === id),
    ).toHaveLength(1);
  });
});

run("deployment surfaces (RT2)", () => {
  const status = async (base: string, path: string) =>
    (await fetch(`${base}${path}`)).status;

  it.each(["/admin", "/api/management/v1/roles", "/api/admin/permissions"])(
    "api mode doesn't serve %s",
    async (path) => {
      expect(await status(API_MODE_URL, path)).toBe(404);
    },
  );

  it("api mode serves REST and GraphQL", async () => {
    expect(await status(API_MODE_URL, "/api/alerts")).toBe(200);
    const graphql = await fetch(`${API_MODE_URL}/api/graphql`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ query: "{ __typename }" }),
    });
    expect(graphql.status).toBe(200);
  });

  it.each([
    "/admin",
    "/api/management/v1/roles",
    "/api/alerts",
    "/api/graphql",
  ])("realtime mode doesn't serve %s", async (path) => {
    expect(await status(REALTIME_URL, path)).toBe(404);
  });

  it("realtime mode answers its probes", async () => {
    expect(await status(REALTIME_URL, "/probes/ready")).toBe(200);
  });
});
