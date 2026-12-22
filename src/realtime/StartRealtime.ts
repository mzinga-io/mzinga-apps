import type { Server as HttpServer } from "http";
import { inject } from "light-my-request";
import type { Payload } from "mzinga";
import { Server } from "socket.io";
import { ChangeFeed } from "./ChangeFeed";
import { ANONYMOUS, Credentials, type Audience } from "./Credentials";
import { ModelFreshness } from "./Freshness";
import { ModelPublishDates } from "./PublishDates";
import { REALTIME_IDENTITY_PATH } from "./IdentityEndpoint";
import type { RealtimeOptions } from "./RealtimeOptions";
import { RealtimeHub, type Reader } from "./RealtimeHub";

type Log = {
  info: (msg: string) => void;
  warn: (msg: string) => void;
  error: (msg: string) => void;
};

export type RealtimeService = {
  hub: RealtimeHub;
  feed: ChangeFeed;
  io: Server;
  Stop: () => Promise<void>;
};

/**
 * light-my-request serves an Express app by changing the prototype of the app's request and
 * response prototypes to its own. Those are `express.request` and `express.response`, shared
 * by every Express app in the process: the public app's responses (probes, metrics, 404s)
 * would then go through light-my-request and fail. The private app gets its own copies first,
 * so only its chain is changed.
 */
export const IsolateExpressPrototypes = (app: {
  request: object;
  response: object;
}): void => {
  for (const own of [app.request, app.response]) {
    const shared = Object.getPrototypeOf(own);
    const copy = Object.create(
      Object.getPrototypeOf(shared),
      Object.getOwnPropertyDescriptors(shared),
    );
    Object.setPrototypeOf(own, copy);
  }
};

/** Reads through Mzinga's REST pipeline in process: same strategies, access rules and hooks as the frontend API. */
export const InProcessReader = (
  privateApp: ((req: any, res: any) => void) & {
    request?: object;
    response?: object;
  },
): Reader => {
  if (privateApp.request && privateApp.response) {
    IsolateExpressPrototypes(
      privateApp as { request: object; response: object },
    );
  }
  return async (path, headers) => {
    const res = await inject(privateApp as any, {
      method: "GET",
      url: path,
      headers: { accept: "application/json", ...headers },
      remoteAddress: "127.0.0.1",
    });
    let body: any;
    try {
      body = res.json();
    } catch {
      body = null;
    }
    return { status: res.statusCode, body };
  };
};

const identityOf = async (
  read: Reader,
  audience: Audience,
): Promise<string | null> => {
  const res = await read(`/api${REALTIME_IDENTITY_PATH}`, audience.headers);
  return res.status === 200 && res.body?.user?.id
    ? String(res.body.user.id)
    : null;
};

const collectionNames = (payload: Payload): Map<string, string> => {
  const names = new Map<string, string>();
  for (const slug of Object.keys(payload.collections || {})) {
    const model = (payload.db as any)?.collections?.[slug];
    const name = model?.collection?.collectionName;
    if (name) names.set(name, slug);
  }
  return names;
};

/**
 * Socket.IO on the public HTTP server of a `MZINGA_MODE=realtime` process.
 *
 * Client protocol (Socket.IO, compatible with the old WebSocket service):
 * - credential in `auth.token` (or the `Authorization` header, or the session cookie from an
 *   allowed origin); none means anonymous; an invalid one refuses the connection;
 * - `auth.locale` (optional);
 * - `subscribe` with a collection or a list, acknowledged with `{ subscribed, refused }`;
 *   `unsubscribe` likewise; `REALTIME_DEFAULT_COLLECTIONS` are subscribed on connect;
 * - events: `<collection>` with the document as the frontend API returns it (depth 1),
 *   `<collection>:delete` with `{ id }`.
 */
export const StartRealtime = (args: {
  payload: Payload;
  privateApp: (req: any, res: any) => void;
  server: HttpServer;
  options: RealtimeOptions;
  log: Log;
}): RealtimeService => {
  const { payload, privateApp, server, options, log } = args;
  const read = InProcessReader(privateApp);
  const io = new Server(server, {
    path: options.path,
    // Browsers from any origin may connect (anonymous B2C sites); cookies only count for
    // allowed origins (Credentials.FromHandshake).
    cors: options.allowedOrigins.length
      ? { origin: options.allowedOrigins, credentials: true }
      : { origin: true, credentials: false },
    serveClient: false,
  });

  let names = collectionNames(payload);
  const slugOf = (name: string): string | undefined => {
    if (!names.has(name)) names = collectionNames(payload); // live custom entities
    return names.get(name);
  };

  const hub = new RealtimeHub({
    read,
    emit: (socketIds, event, data) => {
      if (socketIds.length) io.to(socketIds).emit(event, data);
    },
    collectionExists: (slug) => Boolean(payload.collections?.[slug]),
    hasDrafts: (slug) =>
      Boolean((payload.collections?.[slug]?.config as any)?.versions?.drafts),
    allowList: options.collections,
    warmupLimit: options.warmupLimit,
    visibleCacheSize: options.visibleCacheSize,
    readDelayMs: options.readDelayMs,
    isCurrent: options.readDelayMs > 0 ? ModelFreshness(payload) : undefined,
    ...ModelPublishDates(payload),
    log,
  });

  const feed = new ChangeFeed({
    watch: (pipeline, opts) =>
      (payload.db as any).connection.watch(pipeline, opts),
    slugOf,
    wanted: (slug) => hub.SubscribedCollections().includes(slug),
    onChange: (change) => void hub.OnChange(change),
    log,
  });
  feed.Start();

  io.use(async (socket, next) => {
    const audience = Credentials.FromHandshake(
      socket.handshake as any,
      options.allowedOrigins,
    );
    if (audience !== ANONYMOUS) {
      try {
        if (!(await identityOf(read, audience))) {
          next(new Error("unauthorized"));
          return;
        }
      } catch (error) {
        log.warn(
          `[REALTIME] Credential check failed: ${(error as Error)?.message}`,
        );
        next(new Error("unavailable"));
        return;
      }
    }
    socket.data.audience = audience;
    next();
  });

  io.on("connection", (socket) => {
    const audience: Audience = socket.data.audience || ANONYMOUS;
    const locale =
      typeof socket.handshake.auth?.locale === "string"
        ? socket.handshake.auth.locale
        : undefined;
    hub.AddSocket(socket.id, audience, locale);
    socket.on("subscribe", async (collections: unknown, ack?: unknown) => {
      const result = await hub.Subscribe(socket.id, collections);
      if (typeof ack === "function") ack(result);
    });
    socket.on("unsubscribe", (collections: unknown, ack?: unknown) => {
      const left = hub.Unsubscribe(socket.id, collections);
      if (typeof ack === "function") ack({ unsubscribed: left });
    });
    socket.on("disconnect", () => hub.RemoveSocket(socket.id));
    if (options.defaultCollections.length) {
      void hub
        .Subscribe(socket.id, options.defaultCollections)
        .then((result) => {
          if (result.refused.length)
            socket.emit("subscribe:refused", result.refused);
        });
    }
  });

  // Credentials are checked again: logged-out users, revoked keys and expired tokens lose their sockets.
  const recheck = setInterval(async () => {
    for (const { audience, socketIds } of hub.AudiencesInUse().values()) {
      if (audience.anonymous) continue;
      let valid: boolean;
      try {
        valid = Boolean(await identityOf(read, audience));
      } catch {
        continue; // try again next time
      }
      if (!valid) {
        for (const id of socketIds) {
          const socket = io.sockets.sockets.get(id);
          socket?.emit("unauthorized");
          socket?.disconnect(true);
        }
      }
    }
  }, options.authRecheckSeconds * 1000);
  recheck.unref();

  log.info(
    `[REALTIME] WebSockets on ${options.path}; collections: ${options.collections.join(", ") || "all (access rules apply)"}; on connect: ${options.defaultCollections.join(", ") || "none"}; read delay: ${options.readDelayMs} ms`,
  );

  return {
    hub,
    feed,
    io,
    Stop: async () => {
      clearInterval(recheck);
      hub.Stop();
      await feed.Stop();
      await new Promise<void>((resolve) => io.close(() => resolve()));
    },
  };
};
