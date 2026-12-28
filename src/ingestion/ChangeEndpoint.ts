import type { Endpoint } from "mzinga/config";
import type { PayloadRequest } from "mzinga/types";
import type { EventMode } from "../events/EventContext";
import { SAVE_AS } from "../pipelines/PipelineModel";
import type { SaveAs } from "../pipelines/PipelineModel";
import { AsCaller, UpdateAs } from "./SaveAs";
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
    try {
      await UpdateAs(
        req,
        AsCaller(req, slug, id, events),
        data,
        saveAs as SaveAs,
      );
      return { index, externalId: id, status: "updated", id };
    } catch (error) {
      return failed(errorMessage(error));
    }
  }
}
