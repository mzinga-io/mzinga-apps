import type { Payload } from "mzinga";
import type { PayloadRequest } from "mzinga/types";
import { RequestRestart } from "../management/instancesEndpoints";
import {
  InstanceDoc,
  LoadAliveInstances,
} from "../operations/InstanceHeartbeat";
import { MZingaLogger } from "../utils/MZingaLogger";
import { CUSTOM_ENTITIES_SLUG } from "./CustomEntitiesConstants";
import {
  DefinitionState,
  DefinitionVersion,
  PendingRestart,
  PendingRestarts,
  StateOf,
  ToDefinitionVersion,
} from "./DefinitionStatus";

const CACHE_MS = 2000;
let cache: { at: number; instances: Promise<InstanceDoc[]> } | null = null;

/** Running instances, cached briefly: list views read many definitions at once. */
export const CachedInstances = (payload: Payload): Promise<InstanceDoc[]> => {
  const now = Date.now();
  if (!cache || now - cache.at > CACHE_MS) {
    cache = {
      at: now,
      instances: LoadAliveInstances(payload).catch((error) => {
        MZingaLogger.Instance?.warn(
          `[INSTANCES] Could not read instances: ${error}`,
        );
        return [];
      }),
    };
  }
  return cache.instances;
};

/** Forgets the cached instances (tests). */
export const ResetInstancesCache = () => {
  cache = null;
};

/** Published definitions, as the status needs them. */
export const LoadDefinitionVersions = async (
  payload: Payload,
): Promise<DefinitionVersion[]> => {
  const result = await payload.find({
    collection: CUSTOM_ENTITIES_SLUG,
    depth: 0,
    pagination: false,
    overrideAccess: true,
    where: { _status: { not_equals: "draft" } },
  });
  return result.docs.map(ToDefinitionVersion).filter(Boolean);
};

export const LoadPendingRestarts = async (
  payload: Payload,
): Promise<PendingRestart[]> =>
  PendingRestarts(
    await LoadDefinitionVersions(payload),
    await LoadAliveInstances(payload),
  );

/**
 * Adds `applyStatus` and `restartRequired` to a definition read through the
 * API (LR3). Clients wait for `applied` before creating what depends on it.
 */
export const AnnotateDefinition = async (
  payload: Payload,
  doc: any,
): Promise<any> => {
  const version = ToDefinitionVersion(doc);
  if (!version) {
    return doc;
  }
  let state: DefinitionState;
  if (doc._status === "draft") {
    state = "draft";
  } else {
    state = StateOf(version, await CachedInstances(payload));
  }
  doc.applyStatus = state;
  doc.restartRequired = state === "pendingRestart";
  return doc;
};

const RestartRequested = (req: PayloadRequest): boolean => {
  const value = (req as any)?.query?.restart;
  return value === "true" || value === "1" || value === true;
};

/**
 * `restart=true` on a write (LR3): starts the rolling restart when the
 * change needs one, and reports the outcome in `restart`.
 */
export const RestartIfRequested = async (
  req: PayloadRequest,
  doc: any,
  restartRequired: boolean,
): Promise<any> => {
  if (!RestartRequested(req)) {
    return doc;
  }
  if (!restartRequired) {
    doc.restart = { started: false, reason: "not_needed" };
    return doc;
  }
  try {
    const outcome = await RequestRestart(req, "custom-entity-write");
    doc.restart = outcome.supported
      ? {
          started: outcome.ok,
          operationId: outcome.operationId,
          restartedAt: outcome.restartedAt,
          deployments: outcome.results,
        }
      : { started: false, reason: "not_supported" };
  } catch (error) {
    MZingaLogger.Instance?.error(
      `[RESTART] ${(error as Error)?.stack || error}`,
    );
    doc.restart = { started: false, reason: "failed" };
  }
  return doc;
};

/** Whether removing this definition needs a restart (an instance serves it from its startup config). */
export const RemovalNeedsRestart = async (
  payload: Payload,
  doc: any,
): Promise<boolean> => {
  const version = ToDefinitionVersion(doc);
  if (!version) {
    return false;
  }
  if (version.needsRestart) {
    return true;
  }
  const instances = await LoadAliveInstances(payload).catch(() => []);
  return instances.some(
    (i) => i.definitions?.[version.slug] && !i.definitions[version.slug].live,
  );
};
