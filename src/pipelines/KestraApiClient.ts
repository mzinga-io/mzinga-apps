import type { Payload } from "mzinga";
import {
  API_CLIENTS_SLUG,
  ApiClientKeys,
  KEY_WRITE_CONTEXT,
} from "../utils/ApiClientKeys";
import type { KestraState } from "./PipelineState";

export const KESTRA_CLIENT_NAME = "Kestra pipelines";
/** The built-in role for integrations; an admin gives it more (K12). */
const DEFAULT_ROLES = ["integration"];

type ClientState = Pick<KestraState, "clientId" | "clientKeyIndex">;

/**
 * The API client that pipelines write to Mzinga with (KI4), made from the key
 * in the chart. After that it belongs to the admins: Mzinga changes it only
 * when the chart has another key, so a revoked key stays revoked.
 */
export const EnsureKestraApiClient = async (
  payload: Payload,
  key: string,
  state: ClientState,
  now: Date = new Date(),
): Promise<ClientState> => {
  const index = ApiClientKeys.Index(key, payload.secret);
  const collection = API_CLIENTS_SLUG as any;
  const find = async (where: object): Promise<any> =>
    (
      await payload.find({
        collection,
        where: where as any,
        limit: 1,
        depth: 0,
        overrideAccess: true,
        showHiddenFields: true,
      })
    ).docs[0];
  const owned =
    (state.clientId && (await find({ id: { equals: state.clientId } }))) ||
    (await find({ keyIndex: { equals: index } }));
  if (owned && (state.clientKeyIndex === index || owned.keyIndex === index)) {
    return { clientId: String(owned.id), clientKeyIndex: index };
  }
  const data = {
    keyIndex: index,
    keyPrefix: ApiClientKeys.Prefix(key),
    keyCreatedAt: now.toISOString(),
    previousKeyIndex: null,
    previousKeyValidUntil: null,
  };
  const options = {
    collection,
    overrideAccess: true,
    context: { [KEY_WRITE_CONTEXT]: true },
  };
  if (owned) {
    await payload.update({ ...options, id: owned.id, data });
    return { clientId: String(owned.id), clientKeyIndex: index };
  }
  if (await find({ name: { equals: KESTRA_CLIENT_NAME } })) {
    // Not made here, so its roles weren't meant for pipelines.
    throw new Error(
      `There is another API client named "${KESTRA_CLIENT_NAME}": rename it, so that Mzinga can make the one for Kestra.`,
    );
  }
  const created = await payload.create({
    ...options,
    data: {
      ...data,
      name: KESTRA_CLIENT_NAME,
      description:
        "Made by Mzinga. Pipelines write to collections as this client: give it the roles they need.",
      roles: DEFAULT_ROLES,
      enabled: true,
    } as any,
  });
  return { clientId: String(created.id), clientKeyIndex: index };
};
