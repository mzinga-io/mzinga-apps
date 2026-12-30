import { createHash, timingSafeEqual } from "crypto";
import type { Response } from "express";
import type { Endpoint } from "mzinga/config";
import type { PayloadRequest } from "mzinga/types";
import { Slugs } from "../../collections/Slugs";
import { McpSettings } from "../McpSettings";
import { Refusal } from "../Refusal";
import {
  IsAllowedRedirect,
  IsClientId,
  IsLoopback,
  IsRedirectUri,
  type ReadDocument,
  ReadAssistantClient,
} from "./AssistantClient";
import {
  AccountMark,
  CreateAssistant,
  Disconnect,
  LevelsFor,
  MayConnect,
  PersonOf,
} from "./Assistants";
import {
  ASSISTANT_PATH,
  SIGN_IN_PATH,
  type SignInQuestion,
} from "./SignInModel";
import {
  AUTHORIZE_PATH,
  type Config,
  IssuerOf,
  ResourceOf,
  REVOKE_PATH,
  TOKEN_PATH,
} from "./SignInMetadata";
import {
  LIFETIME_MS,
  type SignInCode,
  type SignInRequest,
  type SignInStore,
  type SignInToken,
  TOKEN_PREFIX,
} from "./SignInStore";

/** Two calls at the same moment aren't a theft: a client that tries again. */
const REUSE_GRACE_MS = 30_000;
const CHALLENGE = /^[A-Za-z0-9_-]{43}$/;
const VERIFIER = /^[A-Za-z0-9._~-]{43,128}$/;
const MAX_STATE = 2_000;

const TOKEN_KEY = Symbol("mzinga.mcp.token");

/**
 * Before every other sign-in: takes the token of an assistant out of the
 * request. Only `/api/mcp` looks at it, so it opens nothing else, and no
 * external provider ever gets it.
 */
export const TakeAssistantToken = (
  req: any,
  _res: unknown,
  next: () => void,
): void => {
  const [scheme, token, ...rest] = String(
    req.headers?.authorization || "",
  ).split(" ");
  if (
    scheme.toLowerCase() === "bearer" &&
    !rest.length &&
    token?.startsWith(TOKEN_PREFIX)
  ) {
    req[TOKEN_KEY] = token;
    delete req.headers.authorization;
  }
  next();
};

export const AssistantTokenOf = (req: any): string | undefined =>
  req[TOKEN_KEY];

const text = (value: unknown): string | undefined =>
  typeof value === "string" && value ? value : undefined;

const isOurs = (config: Config, resource: unknown): boolean =>
  resource === undefined ||
  (typeof resource === "string" &&
    resource.replace(/\/$/, "") === ResourceOf(config));

/** The answer for the assistant, in the address its browser goes back to. */
const backTo = (
  config: Config,
  { redirectUri, state }: SignInRequest,
  answer: Record<string, string>,
): string => {
  const url = new URL(redirectUri);
  for (const [name, value] of Object.entries({
    ...answer,
    ...(state ? { state } : {}),
    iss: IssuerOf(config),
  })) {
    url.searchParams.set(name, value);
  }
  return url.href;
};

const oauthError = (
  res: Response,
  error: string,
  error_description?: string,
) => {
  res
    .status(400)
    .json({ error, ...(error_description && { error_description }) });
};

const fail = (res: Response, status: number, message: string) => {
  res.status(status).json({ errors: [{ message }] });
};

export type SignInOptions = {
  store: (req: PayloadRequest) => SignInStore;
  read?: ReadDocument;
};

export const SignInEndpoints = ({ store, read }: SignInOptions): Endpoint[] => {
  /**
   * Checks only the form of the request. The description of the assistant is
   * read when a person has logged in: strangers can't make Mzinga call an
   * address.
   */
  const authorize = async (req: PayloadRequest, res: Response) => {
    const { config } = req.payload;
    const { query } = req;
    const wrong = [
      [IsClientId(query.client_id), "client_id"],
      [IsRedirectUri(query.redirect_uri), "redirect_uri"],
      [query.response_type === "code", "response_type"],
      [query.code_challenge_method === "S256", "code_challenge_method"],
      [CHALLENGE.test(text(query.code_challenge) || ""), "code_challenge"],
      [isOurs(config, query.resource), "resource"],
      [
        query.state === undefined ||
          (text(query.state) || "").length <= MAX_STATE,
        "state",
      ],
    ].find(([ok]) => !ok);
    if (wrong) {
      // Never sent back to an address that nobody has checked.
      res
        .status(400)
        .type("text/plain")
        .send(
          `The assistant asked for the sign-in in a way that Mzinga doesn't know (${wrong[1]}).`,
        );
      return;
    }
    const id = await store(req).Add("request", {
      clientId: query.client_id as string,
      redirectUri: query.redirect_uri as string,
      challenge: query.code_challenge as string,
      state: text(query.state),
    });
    res.redirect(
      `${IssuerOf(config)}${config.routes.admin}${ASSISTANT_PATH}/${id}`,
    );
  };

  /** The person behind the page, who logged in. Keys and API clients can't agree. */
  const personAsking = async (req: PayloadRequest, res: Response) => {
    const user = req.user as any;
    if (!user) {
      fail(res, 401, "Log in first.");
      return null;
    }
    if (
      user.collection !== Slugs.Users ||
      user._strategy === "api-key" ||
      !(await MayConnect(req.payload as any, user))
    ) {
      fail(
        res,
        403,
        "Your account can't open the backoffice, so no assistant can work in it for you. Ask an administrator of Mzinga.",
      );
      return null;
    }
    return user;
  };

  const clientOf = async (request: SignInRequest) => {
    const client = await ReadAssistantClient(request.clientId, read);
    if (!IsAllowedRedirect(client, request.redirectUri)) {
      throw new Refusal(
        `${client.name} asks to send the answer to an address that isn't its own. Don't go on.`,
      );
    }
    return client;
  };

  const GONE =
    "This question isn't valid any more. Start again from your assistant.";

  const question = async (req: PayloadRequest, res: Response) => {
    const user = await personAsking(req, res);
    if (!user) {
      return;
    }
    const request = await store(req).Get<SignInRequest>(
      "request",
      String(req.params.id),
    );
    if (!request) {
      fail(res, 404, GONE);
      return;
    }
    const client = await clientOf(request);
    res.json({
      name: client.name,
      site: new URL(client.clientId).hostname,
      returnsTo: new URL(request.redirectUri).hostname,
      onThisComputer: IsLoopback(request.redirectUri),
      levels: LevelsFor(user),
      account: user.email || String(user.id),
    } satisfies SignInQuestion);
  };

  const decide = async (req: PayloadRequest, res: Response) => {
    const { config } = req.payload;
    // A page of another site can make a browser send its login.
    if (
      req.headers.origin !== IssuerOf(config) ||
      !req.is("application/json")
    ) {
      fail(res, 403, "This origin isn't allowed");
      return;
    }
    const user = await personAsking(req, res);
    if (!user) {
      return;
    }
    const id = String(req.params.id);
    const waiting = await store(req).Get<SignInRequest>("request", id);
    if (!waiting) {
      fail(res, 404, GONE);
      return;
    }
    const client = await clientOf(waiting);
    const allow = req.body?.allow === true;
    const level = LevelsFor(user).find((known) => known === req.body?.level);
    if (allow && !level) {
      fail(res, 400, "Choose what the assistant may do.");
      return;
    }
    const request = await store(req).Take<SignInRequest>("request", id);
    if (!request) {
      fail(res, 404, GONE);
      return;
    }
    if (!allow) {
      res.json({
        redirectTo: backTo(config, request, { error: "access_denied" }),
      });
      return;
    }
    const code = await store(req).Add("code", {
      ...request,
      user: String(user.id),
      name: client.name,
      level,
      accountMark: await AccountMark(req.payload as any, String(user.id)),
    } as SignInCode);
    res.json({ redirectTo: backTo(config, request, { code }) });
  };

  const giveTokens = async (
    req: PayloadRequest,
    res: Response,
    token: SignInToken,
    level: string,
  ) => {
    const access_token = await store(req).Add("access", token);
    const refresh_token = await store(req).Add("refresh", token);
    res.json({
      access_token,
      token_type: "Bearer",
      expires_in: LIFETIME_MS.access / 1000,
      refresh_token,
      scope: level,
    });
  };

  const fromCode = async (req: PayloadRequest, res: Response) => {
    const { body, payload } = req as any;
    const secret = text(body.code) || "";
    const used = await store(req).Use<SignInCode>("code", secret);
    if (used.state === "again" && used.assistant) {
      await Disconnect(payload, store(req), used.assistant, "code used twice");
    }
    if (used.state !== "ok") {
      return oauthError(res, "invalid_grant");
    }
    const { data } = used;
    const verifier = text(body.code_verifier) || "";
    const proof = createHash("sha256").update(verifier).digest("base64url");
    if (
      data.clientId !== body.client_id ||
      (body.redirect_uri !== undefined &&
        data.redirectUri !== body.redirect_uri) ||
      !VERIFIER.test(verifier) ||
      !timingSafeEqual(Buffer.from(proof), Buffer.from(data.challenge))
    ) {
      return oauthError(res, "invalid_grant");
    }
    const assistant = await CreateAssistant(payload, data);
    if (!assistant) {
      return oauthError(res, "invalid_grant");
    }
    const id = String(assistant.id);
    await store(req).Remember(secret, id);
    await giveTokens(
      req,
      res,
      { assistant: id, clientId: data.clientId },
      data.level,
    );
  };

  const fromRefresh = async (req: PayloadRequest, res: Response) => {
    const { body, payload } = req as any;
    const secret = text(body.refresh_token) || "";
    const known = await store(req).Get<SignInToken>("refresh", secret);
    if (!known || known.clientId !== body.client_id) {
      return oauthError(res, "invalid_grant");
    }
    // First: an expired account keeps its token, for when it is extended.
    const person = await PersonOf(payload, known);
    if (!person) {
      return oauthError(res, "invalid_grant");
    }
    const used = await store(req).Use<SignInToken>("refresh", secret);
    if (
      used.state === "again" &&
      Date.now() - used.usedAt.getTime() > REUSE_GRACE_MS
    ) {
      await Disconnect(
        payload,
        store(req),
        used.data.assistant,
        "renewal used twice",
      );
    }
    if (used.state !== "ok") {
      return oauthError(res, "invalid_grant");
    }
    await giveTokens(req, res, known, person.assistant.level);
  };

  const token = async (req: PayloadRequest, res: Response) => {
    const body = (req.body || {}) as Record<string, unknown>;
    if (!req.is("application/x-www-form-urlencoded")) {
      return oauthError(res, "invalid_request", "Send a form");
    }
    if (!isOurs(req.payload.config, body.resource)) {
      return oauthError(res, "invalid_target");
    }
    if (body.grant_type === "authorization_code") {
      return fromCode(req, res);
    }
    if (body.grant_type === "refresh_token") {
      return fromRefresh(req, res);
    }
    return oauthError(res, "unsupported_grant_type");
  };

  /** RFC 7009: the assistant itself says goodbye. The answer never tells more. */
  const revoke = async (req: PayloadRequest, res: Response) => {
    const { body, payload } = req as any;
    const secret = text(body?.token) || "";
    const found =
      (await store(req).Get<SignInToken>("refresh", secret)) ||
      (await store(req).Get<SignInToken>("access", secret));
    if (found && found.clientId === body.client_id) {
      await Disconnect(
        payload,
        store(req),
        found.assistant,
        "by the assistant",
      );
    }
    res.status(200).end();
  };

  const handle =
    (handler: (req: PayloadRequest, res: Response) => Promise<unknown>) =>
    async (req: any, res: any, next: any) => {
      res.set({ "Cache-Control": "no-store", Pragma: "no-cache" });
      try {
        await handler(req, res);
      } catch (error) {
        if (error instanceof Refusal) {
          fail(res, 422, error.message);
        } else {
          next(error);
        }
      }
    };
  return [
    { path: AUTHORIZE_PATH, method: "get", handler: handle(authorize) },
    { path: TOKEN_PATH, method: "post", handler: handle(token) },
    { path: REVOKE_PATH, method: "post", handler: handle(revoke) },
    { path: `${SIGN_IN_PATH}/:id`, method: "get", handler: handle(question) },
    { path: `${SIGN_IN_PATH}/:id`, method: "post", handler: handle(decide) },
  ];
};

/** The caller of `/api/mcp` with a token, or nothing when it isn't valid. */
export const CallerWithToken = async (
  req: PayloadRequest,
  store: SignInStore,
) => {
  const secret = AssistantTokenOf(req);
  const person =
    secret &&
    (await PersonOf(
      req.payload as any,
      await store.Get<SignInToken>("access", secret),
    ));
  return person && McpSettings.Allows(person.assistant.level, "read")
    ? person
    : null;
};
