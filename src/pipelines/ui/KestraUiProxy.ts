import express from "express";
import type { NextFunction, Request, RequestHandler, Response } from "express";
import http from "http";
import type { IncomingHttpHeaders, IncomingMessage } from "http";
import https from "https";
import type { Payload } from "mzinga";
import { Transform } from "stream";
import { pipeline as pipeStreams } from "stream/promises";
import { RecordAudit } from "../../audit/AuditLog";
import {
  ADMINISTRATION_COLLECTIONS,
  UsesAdministrationCollection,
} from "../../collections/Pipelines";
import { Slugs } from "../../collections/Slugs";
import { APIKeyUtils } from "../../utils/APIKeyUtils";
import { MZingaLogger } from "../../utils/MZingaLogger";
import { PIPELINE_CREDENTIALS_SLUG } from "../CredentialModel";
import { FLOW_NAMESPACE } from "../FlowGenerator";
import { PIPELINES_SLUG } from "../PipelineModel";
import { KESTRA_UI_PATH, KestraUiAccess } from "./KestraUiAccess";
import { HideSecrets, PagePolicy, RewritePage } from "./KestraUiPage";
import type { SecretNames } from "./KestraUiPage";
import { JudgeKestraRequest, WithoutEventLabel } from "./KestraUiRules";

type Env = Record<string, unknown>;
type User = {
  id: string;
  email?: string;
  roles?: string[];
  collection?: string;
};
export type KestraServer = { url: URL; authorization: string };

const CACHE_MS = 10_000;
/** For changes; pages may stay open longer, for live events. */
const ACTION_MS = 60_000;
const MAX_EXECUTIONS = 1_000;
const MAX_PAGE_BYTES = 1_000_000;
/** Without this cookie Kestra shows its own login page. It only is a marker. */
const SIGNED_IN = `kestraBasicAuthenticated=true; Path=${KESTRA_UI_PATH}; SameSite=Strict`;

export const KestraServerFromEnv = (env: Env): KestraServer | null => {
  const text = (name: string) => String(env[name] ?? "").trim();
  const [url, username, password] = [
    text("MZINGA_KESTRA_URL"),
    text("MZINGA_KESTRA_USERNAME"),
    text("MZINGA_KESTRA_PASSWORD"),
  ];
  return url && username && password
    ? {
        url: new URL(url),
        authorization: `Basic ${Buffer.from(`${username}:${password}`).toString("base64")}`,
      }
    : null;
};

/** Keeps a value for some seconds; the calls of one page share it. */
const cached = <T>(read: () => Promise<T>): (() => Promise<T>) => {
  let value: Promise<T> | null = null;
  let until = 0;
  return () => {
    if (!value || Date.now() > until) {
      until = Date.now() + CACHE_MS;
      const reading = read();
      value = reading;
      reading.catch(() => {
        if (value === reading) {
          value = null;
        }
      });
    }
    return value;
  };
};

/** Line by line, so that live events arrive at once. */
const hideSecretsIn = (names: SecretNames): Transform => {
  let rest: Buffer[] = [];
  return new Transform({
    transform(chunk: Buffer, _encoding, done) {
      const end = chunk.lastIndexOf(10);
      if (end < 0) {
        rest.push(chunk);
        return done();
      }
      const lines = Buffer.concat([...rest, chunk.subarray(0, end + 1)]);
      rest = [chunk.subarray(end + 1)];
      return done(null, HideSecrets(lines.toString("utf8"), names));
    },
    flush(done) {
      done(null, HideSecrets(Buffer.concat(rest).toString("utf8"), names));
    },
  });
};

const REQUEST_HEADERS = [
  "accept",
  "accept-language",
  "content-type",
  "content-length",
  "if-none-match",
  "if-modified-since",
  "last-event-id",
  "range",
];
const RESPONSE_HEADERS = [
  "content-type",
  "content-disposition",
  "etag",
  "last-modified",
  "content-range",
  "accept-ranges",
];

const only = (headers: IncomingHttpHeaders, names: string[]) =>
  Object.fromEntries(
    names.flatMap((name) =>
      headers[name] === undefined ? [] : [[name, headers[name] as string]],
    ),
  );

const message = (title: string, text: string) => `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><title>${title}</title></head><body><p>${text}</p></body></html>`;

const isPage = (req: Request) =>
  req.method === "GET" && !req.path.startsWith("/api/");

/** `text` is fixed text of this file, may have links. */
const refuse = (
  req: Request,
  res: Response,
  status: number,
  title: string,
  text: string,
) => {
  res.status(status);
  if (isPage(req)) {
    res.type("html").send(message(title, text));
  } else {
    res.json({ message: title });
  }
};

/**
 * Kestra's pages under the backoffice's own address (K13): a pipeline can be
 * looked at, run by hand and its runs inspected, but not changed.
 *
 * Use it before any body parser, and call it after `payload.init`.
 */
export const KestraUiProxy = (
  payload: Payload,
  server: KestraServer,
): RequestHandler => {
  const router = express.Router();
  const transport = server.url.protocol === "https:" ? https : http;
  const base = server.url.pathname.replace(/\/+$/, "");
  /** Execution → pipeline. Never changes. */
  const executions = new Map<string, string>();

  const send = (
    method: string,
    path: string,
    headers: http.OutgoingHttpHeaders,
    body?: NodeJS.ReadableStream,
    signal?: AbortSignal,
  ) =>
    new Promise<IncomingMessage>((resolve, reject) => {
      const request = transport.request(
        {
          protocol: server.url.protocol,
          hostname: server.url.hostname,
          port: server.url.port,
          method,
          path: `${base}${path}`,
          headers: { ...headers, authorization: server.authorization },
          signal,
        },
        resolve,
      );
      request.on("error", reject);
      if (body) {
        body.pipe(request);
      } else {
        request.end();
      }
    });

  const textOf = async (answer: IncomingMessage, limit: number) => {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of answer) {
      size += chunk.length;
      if (size > limit) {
        answer.destroy();
        throw new Error("The answer of Kestra is too large");
      }
      chunks.push(chunk);
    }
    return Buffer.concat(chunks).toString("utf8");
  };

  const pipelineOf = async (execution: string): Promise<string | null> => {
    const known = executions.get(execution);
    if (known) {
      return known;
    }
    const answer = await send(
      "GET",
      `/api/v1/main/executions/${execution}`,
      { accept: "application/json" },
      undefined,
      AbortSignal.timeout(20_000),
    );
    const text = await textOf(answer, 30_000_000);
    if (answer.statusCode !== 200) {
      return null;
    }
    const { namespace, flowId } = JSON.parse(text);
    if (namespace !== FLOW_NAMESPACE) {
      return null;
    }
    if (executions.size >= MAX_EXECUTIONS) {
      executions.clear();
    }
    executions.set(execution, flowId);
    return flowId;
  };

  /**
   * Pipelines whose runs only admins may see (K26): the ones that use an
   * administration collection now or did in an earlier version.
   */
  const adminOnly = cached(async () => {
    const uses = (prefix: string) => ({
      or: ["trigger", "publications"].map((part) => ({
        [`${prefix}${part}.collectionSlug`]: {
          in: ADMINISTRATION_COLLECTIONS,
        },
      })),
    });
    const { docs } = await payload.findVersions({
      collection: PIPELINES_SLUG as any,
      where: uses("version.") as any,
      limit: 0,
      depth: 0,
      overrideAccess: true,
    });
    return new Set(docs.map((doc: any) => String(doc.parent)));
  });

  const mayOpen = async (user: User, id: string): Promise<boolean> => {
    const { docs } = await payload.find({
      collection: PIPELINES_SLUG as any,
      where: { id: { equals: id } },
      limit: 1,
      depth: 0,
      overrideAccess: true,
    });
    if (!docs[0]) {
      return false;
    }
    return (
      Boolean(user.roles?.includes("admin")) ||
      (!UsesAdministrationCollection(docs[0]) && !(await adminOnly()).has(id))
    );
  };

  const secretNames = cached(async (): Promise<SecretNames> => {
    const { docs } = await payload.find({
      collection: PIPELINE_CREDENTIALS_SLUG as any,
      where: {
        or: [
          { sendIn: { equals: "query" } },
          { tokenIn: { equals: "header" } },
        ],
      } as any,
      pagination: false,
      depth: 0,
      overrideAccess: true,
    });
    const names = (field: string, where: string, value: string) =>
      docs
        .filter((doc: any) => doc[where] === value && doc[field])
        .map((doc: any) => String(doc[field]));
    return {
      parameters: names("sendName", "sendIn", "query"),
      headers: ["set-cookie", ...names("tokenPath", "tokenIn", "header")],
    };
  });

  router.use((req: Request, res: Response, next: NextFunction) => {
    // Runs before Mzinga's own middleware; the authentication reads it.
    (req as any).payload = payload;
    res.set({
      "Cache-Control": "private, no-store",
      // For everything but the page itself: files of a run may be HTML.
      "Content-Security-Policy":
        "default-src 'none'; frame-ancestors 'none'; sandbox",
      "Referrer-Policy": "same-origin",
      "X-Content-Type-Options": "nosniff",
    });
    next();
  });
  router.use(payload.authenticate);
  router.use(APIKeyUtils.RequireEnabledAPIKey);
  router.use((req: Request, res: Response, next: NextFunction) => {
    const user = (req as any).user as (User & { _strategy?: string }) | null;
    if (!user) {
      return refuse(
        req,
        res,
        401,
        "Login needed",
        `<a href="${payload.config.routes.admin}/login">Log in to the backoffice</a>, then open the pipeline again.`,
      );
    }
    // A person in a browser: programs have Mzinga's own API.
    if (
      user.collection !== Slugs.Users ||
      user._strategy === "api-key" ||
      !KestraUiAccess.CanOpen(user)
    ) {
      return refuse(
        req,
        res,
        403,
        "Not allowed",
        "Only admins and pipelines admins can open pipelines in Kestra.",
      );
    }
    return next();
  });

  /** Kestra's own files: the page for every address without a file ending. */
  router.get(
    /^\/ui(\/.*)?$/,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const file = /^\/ui\/((?:assets\/)?[\w.-]+\.(\w+))$/.exec(req.path);
        // Would keep the page and its files in the browser, also after a logout.
        if (file && /^(sw|workbox-.*)\.js$/.test(file[1])) {
          return res.sendStatus(404);
        }
        if (file) {
          const answer = await send(
            "GET",
            req.path,
            only(req.headers, ["accept", "if-none-match", "if-modified-since"]),
          );
          res.status(answer.statusCode || 502);
          res.set(only(answer.headers, RESPONSE_HEADERS));
          if (answer.statusCode === 200) {
            // The names of these files change with their content.
            res.set("Cache-Control", "private, max-age=86400");
          }
          await pipeStreams(answer, res);
          return undefined;
        }
        const answer = await send("GET", "/ui/", { accept: "*/*" });
        const html = await textOf(answer, MAX_PAGE_BYTES);
        const host = req.get("host") || "";
        if (answer.statusCode !== 200 || !/^[\w.-]+(:\d+)?$/.test(host)) {
          throw new Error(`Kestra answered ${answer.statusCode}`);
        }
        const page = RewritePage(html);
        res.set("Content-Security-Policy", PagePolicy(host, page));
        res.append("Set-Cookie", SIGNED_IN);
        return res.type("html").send(page);
      } catch (error) {
        return next(error);
      }
    },
  );

  router.use(async (req: Request, res: Response, next: NextFunction) => {
    try {
      const user = (req as any).user as User;
      const [path, query = ""] = req.url.split("?", 2);
      const verdict = JudgeKestraRequest(
        req.method,
        path,
        new URLSearchParams(query),
      );
      if (verdict.kind === "empty") {
        return res.json({ results: [], total: 0 });
      }
      const id =
        verdict.kind === "execution"
          ? await pipelineOf(verdict.id)
          : verdict.kind === "pipeline"
            ? verdict.id
            : null;
      if (
        verdict.kind === "deny" ||
        (verdict.kind !== "open" && !(id && (await mayOpen(user, id))))
      ) {
        MZingaLogger.Instance?.debug(
          `[PIPELINES] Not passed on to Kestra: ${req.method} ${path}`,
        );
        return refuse(
          req,
          res,
          403,
          "Not available here",
          "Not available here.",
        );
      }
      if (!["GET", "HEAD"].includes(req.method)) {
        let origin = "";
        try {
          origin = new URL(req.get("origin") || "").host;
        } catch {
          // Refused below.
        }
        if (!origin || origin !== req.get("host")) {
          return refuse(req, res, 403, "Not from this page", "");
        }
      }
      const names = await secretNames();
      const action = "action" in verdict && verdict.action;
      const audit = (outcome: "success" | "failure") =>
        RecordAudit(
          payload,
          {
            action: `pipeline.${action}`,
            collection: PIPELINES_SLUG,
            documentId: id as string,
            outcome,
            ...(verdict.kind === "execution"
              ? { details: { run: verdict.id } }
              : {}),
          },
          { user: user as any },
        );
      const closed = new AbortController();
      if (!action) {
        res.on("close", () => closed.abort());
      }
      let answer: IncomingMessage;
      try {
        answer = await send(
          req.method,
          action === "run" ? `${path}?${WithoutEventLabel(query)}` : req.url,
          only(req.headers, REQUEST_HEADERS),
          req,
          // A started run is recorded, also when the browser is gone by then.
          action ? AbortSignal.timeout(ACTION_MS) : closed.signal,
        );
      } catch (error) {
        if (action) {
          await audit("failure");
        }
        throw error;
      }
      const type = String(answer.headers["content-type"] || "");
      res.status(answer.statusCode || 502);
      res.set(only(answer.headers, RESPONSE_HEADERS));
      if (action) {
        await audit((answer.statusCode || 500) < 400 ? "success" : "failure");
      }
      if (type.startsWith("text/event-stream")) {
        // No waiting in a proxy in front of Mzinga.
        res.set("X-Accel-Buffering", "no");
        res.flushHeaders();
      }
      if (/^(application\/(.*\+)?json|text\/)/.test(type)) {
        await pipeStreams(answer, hideSecretsIn(names), res);
      } else {
        await pipeStreams(answer, res);
      }
      return undefined;
    } catch (error) {
      return next(error);
    }
  });

  router.use(
    // Express knows an error handler by its four parameters.
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    (error: Error, req: Request, res: Response, _next: NextFunction) => {
      if (res.headersSent || res.destroyed) {
        // The browser went away, or Kestra did in the middle of an answer.
        res.destroy();
        return;
      }
      MZingaLogger.Instance?.warn(
        `[PIPELINES] Kestra's page could not be shown: ${error.message}`,
      );
      refuse(
        req,
        res,
        502,
        "Kestra doesn't answer",
        "Kestra doesn't answer. It may be restarting: try again in a minute.",
      );
    },
  );
  return router;
};
