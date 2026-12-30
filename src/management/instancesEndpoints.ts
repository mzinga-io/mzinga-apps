import crypto from "crypto";
import type { Response } from "express";
import type { Endpoint } from "mzinga/config";
import type { PayloadRequest } from "mzinga/types";
import { RecordAudit } from "../audit/AuditLog";
import {
  PatchRequest,
  ResolveRestartTarget,
  RestartResult,
  RollingRestart,
} from "../operations/RollingRestart";
// Circular with RestartStatus (RequestRestart): only used inside functions.
import { LoadPendingRestarts } from "../customizations/RestartStatus";
import { LoadAliveInstances } from "../operations/InstanceHeartbeat";
import { MZingaLogger } from "../utils/MZingaLogger";
import {
  NotePrivileged,
  RequireConfirmation,
} from "../privileged/PrivilegedAccess";
import {
  Fail,
  MANAGEMENT_PREFIX,
  RequireAdmin,
  SendError,
} from "./ManagementApi";

export type RestartOutcome =
  | { supported: false }
  | {
      supported: true;
      operationId: string;
      restartedAt: string;
      results: RestartResult[];
      ok: boolean;
    };

/** Test seam: the Kubernetes call and the environment. */
export const RestartDeps: {
  env: () => { [key: string]: string | undefined };
  files?: Parameters<typeof ResolveRestartTarget>[1];
  request?: PatchRequest;
} = { env: () => process.env };

/**
 * Rolling restart, recorded in the audit log (decision AO2). Returns
 * `supported: false` outside Kubernetes or when the chart hasn't granted it.
 */
export const RequestRestart = async (
  req: PayloadRequest,
  via: string,
): Promise<RestartOutcome> => {
  const target = ResolveRestartTarget(RestartDeps.env(), RestartDeps.files);
  if (!target) {
    return { supported: false };
  }
  const operationId = crypto.randomUUID();
  const now = new Date();
  const results = await RollingRestart(target, now, RestartDeps.request);
  const ok = results.every((r) => r.ok);
  MZingaLogger.Instance?.info(
    `[RESTART] ${operationId} by ${req.user?.collection}:${req.user?.id}: ${results
      .map((r) => `${r.deployment}=${r.ok ? "ok" : r.error}`)
      .join(", ")}`,
  );
  await RecordAudit(
    req.payload,
    {
      action: "restart-instance",
      outcome: ok ? "success" : "failure",
      details: {
        mode: "rolling",
        via,
        operationId,
        namespace: target.namespace,
        results,
      },
    },
    { user: req.user as any, context: req.context },
  );
  return {
    supported: true,
    operationId,
    restartedAt: now.toISOString(),
    results,
    ok,
  };
};

export const SendRestartOutcome = (res: Response, outcome: RestartOutcome) => {
  if (!outcome.supported) {
    Fail(
      res,
      501,
      "not_supported",
      "Rolling restart needs Kubernetes and the Helm chart's restart permission (restart.enabled)",
    );
    return;
  }
  const body = {
    operationId: outcome.operationId,
    restartedAt: outcome.restartedAt,
    deployments: outcome.results,
  };
  if (!outcome.ok) {
    res.status(502).json({
      errors: [
        {
          code: "restart_failed",
          message: "One or more Deployments couldn't be restarted",
        },
      ],
      ...body,
    });
    return;
  }
  res.status(202).json(body);
};

export const restartInstances = async (req: PayloadRequest, res: Response) => {
  if (!RequireAdmin(req, res)) return;
  try {
    await RequireConfirmation(req.user);
    const outcome = await RequestRestart(req, "management-api");
    if (outcome.supported) {
      NotePrivileged("Restarted Mzinga");
    }
    SendRestartOutcome(res, outcome);
  } catch (error) {
    if ((error as any)?.status < 500) {
      SendError(req, res, error);
      return;
    }
    MZingaLogger.Instance?.error(
      `[RESTART] ${(error as Error)?.stack || error}`,
    );
    Fail(res, 500, "internal", "Unexpected error");
  }
};

/**
 * Running instances and the custom entity definitions that wait for a
 * restart (LR3). The admin UI shows the restart message from it.
 */
export const listInstances = async (req: PayloadRequest, res: Response) => {
  if (!RequireAdmin(req, res)) return;
  try {
    const [instances, pendingRestart] = await Promise.all([
      LoadAliveInstances(req.payload),
      LoadPendingRestarts(req.payload),
    ]);
    res.status(200).json({
      instances: instances.map((i) => ({
        id: i._id,
        version: i.version,
        startedAt: i.startedAt,
        heartbeatAt: i.heartbeatAt,
      })),
      pendingRestart,
      restartSupported: Boolean(
        ResolveRestartTarget(RestartDeps.env(), RestartDeps.files),
      ),
    });
  } catch (error) {
    MZingaLogger.Instance?.error(
      `[INSTANCES] ${(error as Error)?.stack || error}`,
    );
    Fail(res, 500, "internal", "Unexpected error");
  }
};

export const instancesEndpoints: Endpoint[] = [
  {
    path: `${MANAGEMENT_PREFIX}/instances`,
    method: "get",
    handler: listInstances,
  },
  {
    path: `${MANAGEMENT_PREFIX}/instances/restart`,
    method: "post",
    handler: restartInstances,
  },
];
