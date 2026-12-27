import type { Payload } from "mzinga";
import { UsesAdministrationCollection } from "../collections/Pipelines";
import { PIPELINE_CREDENTIALS_SLUG } from "./CredentialModel";
import { PipelineState } from "./PipelineState";
import type { SecretNames } from "./ui/KestraUiPage";

/** Who may see the runs of a pipeline, and what is hidden in them. Server only. */

/**
 * Runs of a pipeline that uses an administration collection, now or in an
 * earlier version, show what only admins may see (K26).
 */
export const HasAdminOnlyRuns = (
  pipeline: { id: string },
  adminOnly: Set<string>,
): boolean =>
  UsesAdministrationCollection(pipeline) || adminOnly.has(String(pipeline.id));

export const ReadAdminOnly = (payload: Payload): Promise<Set<string>> =>
  PipelineState.Of(payload).AdminOnly();

/** The parameters and headers that credentials send or get a secret in. */
export const ReadSecretNames = async (
  payload: Payload,
): Promise<SecretNames> => {
  const { docs } = await payload.find({
    collection: PIPELINE_CREDENTIALS_SLUG as any,
    where: {
      or: [{ sendIn: { equals: "query" } }, { tokenIn: { equals: "header" } }],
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
};
