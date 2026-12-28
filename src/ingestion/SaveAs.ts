import type { PayloadRequest } from "mzinga/types";
import { EVENT_MODE_KEY } from "../events/EventContext";
import type { EventMode } from "../events/EventContext";
import type { SaveAs } from "../pipelines/PipelineModel";

/** Options for the Local API with the rights and the language of the caller. */
export const AsCaller = (
  req: PayloadRequest,
  collection: string,
  id: string | number,
  events: EventMode = "perRecord",
) => ({
  collection,
  id,
  user: req.user,
  overrideAccess: false,
  depth: 0,
  locale: req.locale,
  fallbackLocale: req.fallbackLocale,
  context: { ...(req.context || {}), [EVENT_MODE_KEY]: events },
});

/** Changes a document as `saveAs` says; without drafts, it is just changed. */
export const UpdateAs = async (
  req: PayloadRequest,
  local: ReturnType<typeof AsCaller>,
  data: Record<string, unknown>,
  saveAs: SaveAs,
): Promise<unknown> => {
  const { payload } = req;
  if (!payload.collections[local.collection]?.config.versions?.drafts) {
    return payload.update({ ...local, data });
  }
  let draft = saveAs === "draft";
  if (saveAs === "keep") {
    // A change is always based on the newest version. Saving it as published
    // would publish a draft that somebody is still writing.
    const latest = (await payload.findByID({ ...local, draft: true })) as {
      _status?: string;
    };
    draft = latest._status === "draft";
  }
  return payload.update({
    ...local,
    draft,
    data: { ...data, _status: draft ? "draft" : "published" },
  });
};
