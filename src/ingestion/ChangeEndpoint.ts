import type { Endpoint } from "mzinga/config";
import type { PayloadRequest } from "mzinga/types";
import { EVENT_MODE_KEY } from "../events/EventContext";
import type { EventMode } from "../events/EventContext";
import { SAVE_AS } from "../pipelines/PipelineModel";
import { errorMessage, UpsertEndpoint } from "./UpsertEndpoint";
import type { Item, ItemResult } from "./UpsertEndpoint";

/** The way to save travels next to the fields, under a name no field can have. */
const SAVE_AS_KEY = "$saveAs";

/**
 * POST /api/<slug>/change: changes documents by their Mzinga ID, for pipelines.
 * Only the fields that are sent change, in the language of `?locale=`. Never
 * creates a document. Otherwise as the upsert endpoint: a result per item, the
 * caller's rights, and safe to repeat with an `Idempotency-Key`.
 *
 * Body: { docs: [{ id: "...", ...fields }], saveAs?: SaveAs }
 */
export class ChangeEndpoint extends UpsertEndpoint {
  protected readonly scope = "change:";

  constructor(slug: string, env: Record<string, unknown> = process.env) {
    super({ slug, externalIdField: "id", readModel: false }, env);
  }

  ToEndpoint(): Endpoint {
    const { handler } = super.ToEndpoint();
    return { path: "/change", method: "post", handler };
  }

  /** IDs are unique already. */
  protected EnsureIndex(): Promise<void> {
    return Promise.resolve();
  }

  protected Validate(body: {
    docs?: unknown;
    events?: unknown;
    saveAs?: unknown;
  }): { docs: Item[]; events: EventMode } | string {
    const valid = super.Validate(body);
    if (typeof valid === "string") {
      return valid;
    }
    const saveAs = body.saveAs ?? "keep";
    return (SAVE_AS as readonly unknown[]).includes(saveAs)
      ? {
          ...valid,
          docs: valid.docs.map((doc) => ({ ...doc, [SAVE_AS_KEY]: saveAs })),
        }
      : `saveAs must be one of: ${SAVE_AS.join(", ")}.`;
  }

  protected async RunItem(
    req: PayloadRequest,
    item: Item,
    index: number,
    events: EventMode,
  ): Promise<ItemResult> {
    const { slug } = this.settings;
    const { id, [SAVE_AS_KEY]: saveAs, op, ...data } = item;
    const failed = (error: string): ItemResult => ({
      index,
      externalId: id as string,
      status: "failed",
      error,
    });
    if ((typeof id !== "string" || !id.trim()) && typeof id !== "number") {
      return { index, status: "failed", error: '"id" is required.' };
    }
    if (op !== undefined) {
      return failed('"op" isn\'t possible here: documents are only changed.');
    }
    const local = {
      collection: slug,
      id,
      user: req.user,
      overrideAccess: false,
      depth: 0,
      locale: req.locale,
      fallbackLocale: req.fallbackLocale,
      context: { ...(req.context || {}), [EVENT_MODE_KEY]: events },
    };
    try {
      if (!req.payload.collections[slug]?.config.versions?.drafts) {
        await req.payload.update({ ...local, data });
        return { index, externalId: id, status: "updated", id };
      }
      let draft = saveAs === "draft";
      if (saveAs === "keep") {
        // A change is always based on the newest version. Saving it as
        // published would publish a draft that somebody is still writing.
        const latest = (await req.payload.findByID({
          ...local,
          draft: true,
        })) as { _status?: string };
        draft = latest._status === "draft";
      }
      await req.payload.update({
        ...local,
        draft,
        data: { ...data, _status: draft ? "draft" : "published" },
      });
      return { index, externalId: id, status: "updated", id };
    } catch (error) {
      return failed(errorMessage(error));
    }
  }
}
