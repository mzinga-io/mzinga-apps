import crypto from "node:crypto";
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
import { MZingaLogger } from "../utils/MZingaLogger";
import { Fail, MANAGEMENT_PREFIX, RequireAdmin } from "./ManagementApi";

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
    SendRestartOutcome(res, await RequestRestart(req, "management-api"));
  } catch (error) {
    MZingaLogger.Instance?.error(
      `[RESTART] ${(error as Error)?.stack || error}`,
    );
    Fail(res, 500, "internal", "Unexpected error");
  }
};

export const instancesEndpoints: Endpoint[] = [
  {
    path: `${MANAGEMENT_PREFIX}/instances/restart`,
    method: "post",
    handler: restartInstances,
  },
];
