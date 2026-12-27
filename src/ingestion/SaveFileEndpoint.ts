import type { UploadedFile } from "express-fileupload";
import type { Response } from "express";
import type { Endpoint } from "mzinga/config";
import type { PayloadRequest } from "mzinga/types";
import { ResolveOrigin } from "../events/EventContext";
import { MZingaLogger } from "../utils/MZingaLogger";
import {
  GetIdempotencyStore,
  IsValidIdempotencyKey,
  RequestHash,
} from "./IdempotencyStore";

const errorBody = (message: string) => ({ errors: [{ message }] });

/**
 * POST /api/<slug>/save-file: saves a file as a new document, or as the new
 * file of a document. For pipelines: unlike a normal upload it is safe to
 * repeat, because the same `Idempotency-Key` gives the first answer again,
 * even when the content is different by then.
 *
 * A form with `file` and `_payload`, JSON: { data, filename?, id? }. The
 * caller's rights, validation, hooks and events apply as for every upload.
 */
export class SaveFileEndpoint {
  constructor(private readonly slug: string) {}

  ToEndpoint(): Endpoint {
    return {
      path: "/save-file",
      method: "post",
      handler: (req, res) => this.Handle(req as PayloadRequest, res),
    };
  }

  async Handle(req: PayloadRequest, res: Response): Promise<void> {
    res.set("Cache-Control", "no-store");
    const refuse = (status: number, message: string) => {
      res.status(status).json(errorBody(message));
    };
    if (!req.user) {
      return refuse(401, "Unauthorized");
    }
    const { data, filename, id } = (req.body || {}) as Record<string, any>;
    const file = req.files?.file as UploadedFile | UploadedFile[] | undefined;
    if (!file || Array.isArray(file)) {
      return refuse(400, "One file is needed.");
    }
    if (file.truncated) {
      return refuse(
        413,
        "The file is larger than Mzinga accepts (UPLOADS_FILE_SIZE_BYTES).",
      );
    }
    if (data !== undefined && (typeof data !== "object" || !data)) {
      return refuse(400, '"data" must be an object.');
    }
    const header = req.headers?.["idempotency-key"];
    const key = Array.isArray(header) ? header[0] : header;
    if (key !== undefined && !IsValidIdempotencyKey(key)) {
      return refuse(
        400,
        "Idempotency-Key must be 1 to 128 letters, digits, '.', '_', ':' or '-'.",
      );
    }
    const store = key ? GetIdempotencyStore(req.payload) : undefined;
    const scope = `${this.slug}:save-file:${ResolveOrigin(req.user)}`;
    try {
      const claim = await store?.Claim(scope, key, RequestHash("save-file"));
      if (claim?.kind === "replay") {
        res.set("Idempotent-Replayed", "true");
        res.status(claim.response.status).json(claim.response.body);
        return;
      }
      if (claim?.kind === "conflict") {
        return refuse(
          409,
          "A request with this Idempotency-Key is still running.",
        );
      }
    } catch (error) {
      MZingaLogger.Instance?.error(`[INGESTION] ${this.slug}: ${error}`);
      return refuse(500, "The file couldn't be saved.");
    }
    let body: Record<string, unknown>;
    try {
      const local = {
        collection: this.slug,
        user: req.user,
        overrideAccess: false,
        depth: 0,
        locale: req.locale,
        fallbackLocale: req.fallbackLocale,
        context: { ...(req.context || {}) },
        data: data || {},
        file: {
          data: file.data,
          mimetype: file.mimetype,
          name: typeof filename === "string" && filename ? filename : file.name,
          size: file.size,
        },
      };
      const saved = (await (id
        ? req.payload.update({ ...local, id: String(id) })
        : req.payload.create(local))) as Record<string, unknown>;
      body = Object.fromEntries(
        ["id", "filename", "mimeType", "filesize", "url"].map((name) => [
          name,
          saved[name] ?? null,
        ]),
      );
    } catch (error) {
      await store?.Release(scope, key).catch(() => undefined);
      const { status, message } = error as {
        status?: number;
        message?: string;
      };
      if (status >= 400 && status < 500) {
        return refuse(status, message);
      }
      MZingaLogger.Instance?.error(`[INGESTION] ${this.slug}: ${error}`);
      return refuse(500, "The file couldn't be saved.");
    }
    // It is saved: a store that is away must not make the caller repeat it.
    await store
      ?.Complete(scope, key, { status: 200, body })
      .catch((error) =>
        MZingaLogger.Instance?.error(`[INGESTION] ${this.slug}: ${error}`),
      );
    res.status(200).json(body);
  }
}
