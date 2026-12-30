import type { Response } from "express";
import type { Payload } from "mzinga";
import type { Endpoint } from "mzinga/config";
import type { PayloadRequest } from "mzinga/types";
import { AUDIT_DETAILS_CONTEXT, RecordAudit } from "../audit/AuditLog";
import { Fail, IntParam } from "../management/ManagementApi";
import { MZingaLogger } from "../utils/MZingaLogger";
import { EVENT_INPUT, MESSAGE_INPUT } from "./FlowGenerator";
import { KestraClient, TOO_LARGE } from "./KestraClient";
import type { KestraError, KestraLog, KestraRun } from "./KestraClient";
import { PIPELINES_SLUG } from "./PipelineModel";
import type { Pipeline } from "./PipelineModel";
import {
  DetailOf,
  EventLabelOf,
  IsOver,
  RUN_STATES,
  RunStateOf,
  SummaryOf,
  WithoutGeneral,
} from "./PipelineRuns";
import type { RunState } from "./PipelineRuns";

/**
 * Runs of a pipeline in the backoffice and the API (KI3). Who may read the
 * pipeline sees its runs, who may change it starts, repeats and stops them:
 * for a custom role these are the pipelines it owns (K11). Server only.
 */
const RUN_ID = /^[A-Za-z0-9]{1,64}$/;
const STEP_KEY = /^step\d{1,3}$/;
const MAX_RESULT_BYTES = 1_000_000;
/** Failed items of a "for each" step whose messages are shown. */
const MAX_ITEMS = 5;

type Context = {
  req: PayloadRequest;
  res: Response;
  kestra: KestraClient;
  pipeline: Pipeline & { id: string };
};

/** For tests. */
export const RunsBackend = {
  Kestra: (): KestraClient | null => KestraClient.FromEnv(process.env),
};

/** The pipeline when the rules allow `operation`; the access rules of admins count too. */
const allowed = async (
  req: PayloadRequest,
  id: string,
  operation: "read" | "update",
): Promise<Context["pipeline"] | null> => {
  const { payload } = req;
  const rule = payload.collections[PIPELINES_SLUG as any].config.access[
    operation
  ] as any;
  const result = await rule({ req, id });
  if (!result) {
    return null;
  }
  const { docs } = await payload.find({
    collection: PIPELINES_SLUG as any,
    where: {
      and: [
        { id: { equals: id } },
        ...(typeof result === "object" ? [result] : []),
      ],
    } as any,
    limit: 1,
    depth: 0,
    overrideAccess: true,
  });
  return (docs[0] as any) ?? null;
};

const isAdmin = (req: PayloadRequest): boolean =>
  Boolean((req.user as any)?.roles?.includes("admin"));

/** Not before it is needed: these need what Mzinga sets up when it starts. */
const adminOnlyRuns = async (
  payload: Payload,
  pipeline: Context["pipeline"],
): Promise<boolean> => {
  const { HasAdminOnlyRuns, ReadAdminOnly } = await import("./RunAccess");
  return HasAdminOnlyRuns(pipeline, await ReadAdminOnly(payload));
};

const send = async ({ req, res }: Context, body: object, status = 200) => {
  const [{ ReadSecretNames }, { HideSecrets }] = await Promise.all([
    import("./RunAccess"),
    import("./ui/KestraUiPage"),
  ]);
  res
    .status(status)
    .type("json")
    .send(
      HideSecrets(JSON.stringify(body), await ReadSecretNames(req.payload)),
    );
};

const handle =
  (
    operation: "read" | "update",
    action: (context: Context) => Promise<unknown>,
  ) =>
  async (req: PayloadRequest, res: Response): Promise<void> => {
    res.set("Cache-Control", "no-store");
    if (!req.user) {
      return Fail(res, 401, "unauthorized", "Authentication required");
    }
    try {
      const pipeline = await allowed(req, String(req.params.id), operation);
      if (!pipeline) {
        return Fail(
          res,
          404,
          "not_found",
          "There is no pipeline with this ID that you can use.",
        );
      }
      if (!isAdmin(req) && (await adminOnlyRuns(req.payload, pipeline))) {
        return Fail(
          res,
          403,
          "forbidden",
          "This pipeline uses, or used, an administration collection: only admins see its runs.",
        );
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
      await action({ req, res, kestra, pipeline });
    } catch (error) {
      const { status, message } = error as KestraError;
      MZingaLogger.Instance?.warn(`[PIPELINES] Runs: ${message}`);
      if (res.headersSent) {
        return;
      }
      if (status === 404) {
        Fail(res, 404, "not_found", "Kestra doesn't have it (any more).");
      } else if (status >= 400 && status < 500 && status !== 401) {
        Fail(res, 409, "conflict", message);
      } else {
        Fail(
          res,
          502,
          "unavailable",
          "Kestra doesn't answer. It may be restarting: try again in a minute.",
        );
      }
    }
  };

const runOf = async ({
  req,
  res,
  kestra,
  pipeline,
}: Context): Promise<KestraRun | null> => {
  const id = String(req.params.run);
  const run = RUN_ID.test(id)
    ? await kestra.Run(String(pipeline.id), id)
    : null;
  if (!run) {
    Fail(res, 404, "not_found", "There is no run with this ID.");
  }
  return run;
};

const list = async (context: Context) => {
  const { req, res, kestra, pipeline } = context;
  const { state } = req.query;
  if (state && !Object.keys(RUN_STATES).includes(String(state))) {
    return Fail(
      res,
      400,
      "invalid",
      `state must be one of ${Object.keys(RUN_STATES).join(", ")}`,
      "state",
    );
  }
  const page = IntParam(req.query.page, 1, 1, 1000);
  const limit = IntParam(req.query.limit, 10, 1, 100);
  const { results, total } = await kestra.Runs(String(pipeline.id), {
    page,
    size: limit,
    states: state ? [...RUN_STATES[String(state) as RunState]] : [],
  });
  return send(context, {
    docs: results.map(SummaryOf),
    totalDocs: total,
    page,
    limit,
    totalPages: Math.max(1, Math.ceil(total / limit)),
  });
};

/** Messages of failed items, each with its number. */
const itemLogs = async (
  { kestra, pipeline }: Context,
  run: KestraRun,
): Promise<KestraLog[]> => {
  const hasLoop = run.taskRunList?.some(({ taskId }) =>
    taskId.endsWith("_each"),
  );
  if (
    !hasLoop ||
    !["failed", "warning"].includes(RunStateOf(run.state.current))
  )
    return [];
  const failed = (await kestra.FailedItems(String(pipeline.id), 100))
    .filter(({ parentId }) => parentId === run.id)
    .sort((a, b) => (a.loopRun?.index ?? 0) - (b.loopRun?.index ?? 0))
    .slice(0, MAX_ITEMS);
  const logs = await Promise.all(
    failed.map(async ({ id, loopRun }) =>
      WithoutGeneral(await kestra.Logs(id))
        .filter(({ level }) => level === "ERROR")
        .map((log) => ({
          ...log,
          message:
            loopRun?.index === undefined
              ? log.message
              : `Item ${loopRun.index + 1}: ${log.message}`,
        })),
    ),
  );
  return logs.flat();
};

const detail = async (context: Context) => {
  const { kestra, pipeline } = context;
  const run = await runOf(context);
  if (!run) return undefined;
  const [logs, items, revision] = await Promise.all([
    kestra.Logs(run.id),
    itemLogs(context, run),
    // A pipeline with an error isn't in Kestra.
    kestra.Revision(run.flowId).catch(() => undefined),
  ]);
  return send(
    context,
    DetailOf(run, pipeline as any, logs, items, revision !== run.flowRevision),
  );
};

/** What started the run, or what a step gave to the next one. */
const data = async (context: Context) => {
  const { req, res, kestra } = context;
  const step = String(req.params.step);
  if (step !== "start" && !STEP_KEY.test(step)) {
    return Fail(res, 404, "not_found", "There is no such step.");
  }
  const run = await runOf(context);
  if (!run) return undefined;
  let value: unknown;
  if (step === "start") {
    value =
      run.inputs?.[EVENT_INPUT] ??
      run.trigger?.variables?.data ??
      run.trigger?.variables?.value ??
      run.inputs?.[MESSAGE_INPUT] ??
      null;
  } else {
    const task = run.taskRunList?.find(({ taskId }) => taskId === step);
    if (!task) {
      return Fail(res, 404, "not_found", "The step gave no result.");
    }
    try {
      value = (await kestra.Outputs(run.id, task.id, MAX_RESULT_BYTES)).value;
    } catch (error) {
      if ((error as KestraError).status !== TOO_LARGE) throw error;
      return Fail(
        res,
        413,
        "too_large",
        "The result is larger than 1 MB: too large to show here.",
      );
    }
  }
  // Steps hand on JSON as text.
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      // A text that isn't JSON.
    }
  }
  return send(context, { data: value ?? null });
};

const audit = async (
  { req, pipeline }: Context,
  action: string,
  details: object,
  act: () => Promise<string | void>,
): Promise<string | void> => {
  const record = (outcome: "success" | "failure", run?: string | void) =>
    RecordAudit(
      req.payload,
      {
        action: `pipeline.${action}`,
        collection: PIPELINES_SLUG,
        documentId: String(pipeline.id),
        outcome,
        details: {
          ...(req.context?.[AUDIT_DETAILS_CONTEXT] as object),
          ...details,
          ...(run ? { newRun: run } : {}),
        },
      } as any,
      { user: req.user as any },
    );
  try {
    const run = await act();
    await record("success", run);
    return run;
  } catch (error) {
    await record("failure");
    throw error;
  }
};

const canStart = ({ res, pipeline }: Context): boolean => {
  if (pipeline.enabled === true) return true;
  Fail(res, 409, "conflict", "The pipeline is disabled: enable it first.");
  return false;
};

export const EVENT_FORM =
  '{"data":{"operation":"create","doc":{the record, with its id}}}, with previousDoc next to doc for an update';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Without the record, the steps find nothing and the run sends empty records. */
const isWholeEvent = (value: unknown): boolean =>
  isRecord(value) &&
  isRecord(value.data) &&
  isRecord(value.data.doc) &&
  Object.keys(value.data.doc).length > 0;

/** Body: { data }, the event or message to start with. */
const start = async (context: Context) => {
  const { req, res, kestra, pipeline } = context;
  if (!canStart(context)) return undefined;
  const given = (req.body as { data?: unknown } | undefined)?.data;
  const { type } = pipeline.trigger;
  if (type === "event" && !isWholeEvent(given)) {
    return Fail(
      res,
      400,
      "invalid",
      `"data" must be the whole event: ${EVENT_FORM}.`,
      "data",
    );
  }
  const inputs: Record<string, string> =
    type === "schedule" || given === undefined
      ? {}
      : {
          [type === "event" ? EVENT_INPUT : MESSAGE_INPUT]:
            JSON.stringify(given),
        };
  const id = await audit(context, "run", {}, () =>
    kestra.StartByHand(String(pipeline.id), inputs),
  );
  return send(context, { id }, 201);
};

/**
 * A new run with the same data and the pipeline as it is now. An event whose
 * run failed, with an unchanged pipeline, stays the same event: targets that
 * have it don't get it twice. Otherwise it is a new one, because targets
 * would refuse, or not take, other data under the old one.
 */
const repeat = async (context: Context) => {
  const { res, kestra, pipeline } = context;
  if (!canStart(context)) return undefined;
  const run = await runOf(context);
  if (!run) return undefined;
  if (!IsOver(RunStateOf(run.state.current))) {
    return Fail(res, 409, "conflict", "The run isn't over yet.");
  }
  const revision = await kestra.Revision(String(pipeline.id));
  const isRetry =
    Boolean(EventLabelOf(run)) &&
    revision === run.flowRevision &&
    RunStateOf(run.state.current) === "failed";
  const inputs = Object.fromEntries(
    [EVENT_INPUT, MESSAGE_INPUT]
      .filter((name) => typeof run.inputs?.[name] === "string")
      .map((name) => [name, run.inputs[name] as string]),
  );
  const id = await audit(context, "replay", { run: run.id }, () =>
    isRetry || !Object.keys(inputs).length
      ? kestra.Replay(run.id, revision)
      : kestra.StartByHand(String(pipeline.id), inputs),
  );
  return send(context, { id }, 201);
};

const stop = async (context: Context) => {
  const { res, kestra } = context;
  const run = await runOf(context);
  if (!run) return undefined;
  if (IsOver(RunStateOf(run.state.current))) {
    return Fail(res, 409, "conflict", "The run is already over.");
  }
  await audit(context, "kill", { run: run.id }, () => kestra.Kill(run.id));
  return send(context, { id: run.id }, 202);
};

export const PIPELINE_RUN_ENDPOINTS: Endpoint[] = [
  { path: "/:id/runs", method: "get", handler: handle("read", list) },
  { path: "/:id/runs", method: "post", handler: handle("update", start) },
  { path: "/:id/runs/:run", method: "get", handler: handle("read", detail) },
  {
    path: "/:id/runs/:run/data/:step",
    method: "get",
    handler: handle("read", data),
  },
  {
    path: "/:id/runs/:run/repeat",
    method: "post",
    handler: handle("update", repeat),
  },
  {
    path: "/:id/runs/:run/stop",
    method: "post",
    handler: handle("update", stop),
  },
] as Endpoint[];
