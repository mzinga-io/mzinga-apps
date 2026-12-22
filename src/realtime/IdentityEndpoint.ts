import type { Endpoint } from "mzinga/config";

export const REALTIME_IDENTITY_PATH = "/realtime/identity";

/**
 * `GET /api/realtime/identity`: who the request's credential is, after every strategy
 * Mzinga runs on HTTP requests (tokens, API client keys, OIDC). Registered only in
 * realtime mode, whose HTTP routes are reached in process and never exposed.
 */
export const realtimeIdentityEndpoints: Endpoint[] = [
  {
    path: REALTIME_IDENTITY_PATH,
    method: "get",
    handler: (req, res) => {
      const user = (req as { user?: { id?: unknown; collection?: string } })
        .user;
      res.status(200).json({
        user: user?.id
          ? { id: String(user.id), collection: user.collection || null }
          : null,
      });
    },
  },
];
