import type { Response } from "express";
import type { Endpoint } from "mzinga/config";
import type { PayloadRequest } from "mzinga/types";
import { Fail } from "../management/ManagementApi";
import { MZingaLogger } from "../utils/MZingaLogger";
import { KestraError } from "./KestraClient";
import type { KestraClient } from "./KestraClient";
import {
  EXPRESSION_REFUSED,
  FindKestraExpressions,
  PIPELINES_SLUG,
  ValidateJsonata,
} from "./PipelineModel";
import { RunsBackend } from "./PipelineRunEndpoints";
import { WithoutGeneral } from "./PipelineRuns";

/**
 * Tries a transformation on sample data (KI6), in Kestra itself: its JSONata
 * isn't the one of the browser, so only this shows what a run will do. Calls
 * nothing and leaves nothing behind. Server only.
 */
const MAX_DATA_LENGTH = 1_000_000;
const LOG_ATTEMPTS = 5;
const LOG_WAIT_MS = 300;

export type PreviewResult =
  | { ok: true; result: unknown; isEmpty: boolean }
  | { ok: false; message: string };

const wait = (ms: number) =>
  new Promise<void>((done) => {
    setTimeout(done, ms);
  });

export const RunPreview = async (
  kestra: KestraClient,
  expression: string,
  data: string,
): Promise<PreviewResult> => {
  const run = await kestra.Preview(expression, data);
  try {
    const task = run.taskRunList?.[0];
    if (run.state.current === "SUCCESS" && task) {
      const { value } = await kestra.Outputs(
        run.id,
        task.id,
        MAX_DATA_LENGTH * 2,
      );
      // `v` is missing when the expression finds nothing.
      const { v } = JSON.parse(String(value)) as { v?: unknown };
      return { ok: true, result: v ?? null, isEmpty: v === undefined };
    }
    // Kestra writes the messages a moment after the end.
    for (let attempt = 0; attempt < LOG_ATTEMPTS; attempt += 1) {
      const errors = WithoutGeneral(await kestra.Logs(run.id)).filter(
        ({ level, message }) => level === "ERROR" && message,
      );
      if (errors.length) {
        return { ok: false, message: errors[0].message.trim().slice(0, 2000) };
      }
      await wait(LOG_WAIT_MS);
    }
    return { ok: false, message: "The expression failed, without a reason." };
  } finally {
    // Sample data may be real data. What stays is removed with the old runs.
    await kestra.DeleteRun(run.id).catch((error: Error) => {
      MZingaLogger.Instance?.warn(
        `[PIPELINES] A preview wasn't removed: ${error.message}`,
      );
    });
  }
};

/** Body: { expression, data }. */
const preview = async (req: PayloadRequest, res: Response): Promise<void> => {
  res.set("Cache-Control", "no-store");
  if (!req.user) {
    return Fail(res, 401, "unauthorized", "Authentication required");
  }
  const { create } =
    req.payload.collections[PIPELINES_SLUG as any].config.access;
  if (!(await create({ req } as any))) {
    return Fail(res, 403, "forbidden", "Only who defines pipelines can do it.");
  }
  const { expression, data } = (req.body || {}) as Record<string, unknown>;
  const valid = ValidateJsonata(expression);
  if (valid !== true) {
    return Fail(res, 400, "invalid", valid, "expression");
  }
  if (FindKestraExpressions(expression).length) {
    return Fail(res, 400, "invalid", EXPRESSION_REFUSED, "expression");
  }
  const text = JSON.stringify(data ?? null);
  if (text.length > MAX_DATA_LENGTH) {
    return Fail(res, 413, "too_large", "Use at most 1 MB of data.", "data");
  }
  const kestra = RunsBackend.Kestra();
  if (!kestra) {
    return Fail(
      res,
      503,
      "unavailable",
      "Mzinga has no connection to Kestra here.",
    );
  }
  try {
    res.json(await RunPreview(kestra, expression as string, text));
  } catch (error) {
    MZingaLogger.Instance?.warn(
      `[PIPELINES] Preview: ${(error as Error).message}`,
    );
    const isMissing = (error as KestraError).status === 404;
    Fail(
      res,
      isMissing ? 503 : 502,
      "unavailable",
      isMissing
        ? "Kestra isn't ready for it yet: try again in a minute."
        : "Kestra doesn't answer. It may be restarting: try again in a minute.",
    );
  }
};

export const PIPELINE_PREVIEW_ENDPOINT = {
  path: "/preview",
  method: "post",
  handler: preview,
} as Endpoint;
