import { AccessUtils } from "../utils/AccessUtils";
import {
  CredentialDoc,
  CredentialMismatch,
  CredentialUses,
  IsNotConnected,
  IsWaitingForSecret,
  PIPELINE_CREDENTIALS_SLUG,
  WithSystemAddresses,
} from "./CredentialModel";
import type { Problem } from "./PipelineModel";

const access = new AccessUtils();

const idOf = (value: any): string =>
  String((value && typeof value === "object" ? value.id : value) ?? "");

/**
 * What is wrong with the credentials a pipeline names. Someone else's
 * credential answers the same as a missing one, so names can't be probed.
 */
export const CredentialProblems = async (
  pipeline: any,
  previous: any,
  req: any,
): Promise<Problem[]> => {
  const named = CredentialUses(pipeline);
  if (!named.length) {
    return [];
  }
  const { docs } = await req.payload.find({
    collection: PIPELINE_CREDENTIALS_SLUG,
    where: { name: { in: [...new Set(named.map((use) => use.name))] } },
    limit: 0,
    pagination: false,
    depth: 0,
    overrideAccess: true,
    req,
  });
  const byName = new Map<string, CredentialDoc>(
    docs.map((doc: CredentialDoc) => [doc.name, doc]),
  );
  const alreadyUsed = new Set(CredentialUses(previous).map((use) => use.name));
  // No user: Mzinga's own code, through the Local API.
  const anyOwner = !req.user || access.GetIsPipelinesAdmin({ req } as any);
  const uses = CredentialUses(WithSystemAddresses(pipeline, byName));
  return uses.flatMap((use) => {
    const credential = byName.get(use.name);
    const reachable =
      credential &&
      (anyOwner ||
        alreadyUsed.has(use.name) ||
        idOf(credential.owner) === idOf(req.user));
    if (!reachable) {
      return [
        {
          field: use.field,
          message: `There is no credential "${use.name}" that you can use.`,
        },
      ];
    }
    const message =
      pipeline.enabled === true && IsWaitingForSecret(credential)
        ? `"${use.name}" is waiting for its secret: someone must enter it in the credential before this pipeline can be enabled.`
        : pipeline.enabled !== true && IsNotConnected(credential)
          ? // Its address comes with the secret. Checked again to enable it.
            null
          : CredentialMismatch(use, credential);
    return message ? [{ field: use.field, message }] : [];
  });
};
