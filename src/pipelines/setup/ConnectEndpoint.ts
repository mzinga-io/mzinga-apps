import type { Response } from "express";
import type { Endpoint } from "mzinga/config";
import type { PayloadRequest } from "mzinga/types";
import { Fail } from "../../management/ManagementApi";
import { MZingaLogger } from "../../utils/MZingaLogger";
import { PIPELINE_CREDENTIALS_SLUG } from "../CredentialModel";
import { ValidateCredentialName } from "../PipelineModel";
import { ReadAnswersOf, SetupGuideOf, WithoutSecrets } from "./SetupGuides";
import type { SetupGuide } from "./SetupGuides";
import { TestSetup } from "./SetupTest";
import { SendQuestion } from "../../privileged/PrivilegedModel";

/** Set only here: a caller can't claim that a credential was tested. */
export const TESTED_CONTEXT = "mzingaCredentialTested";

const MAX_NAMES = 100;

/** `jira`, or `jira-2` when somebody has that one, also when it is hidden. */
const freeName = async (
  req: PayloadRequest,
  { credentialName }: SetupGuide,
): Promise<string> => {
  const { docs } = await req.payload.find({
    collection: PIPELINE_CREDENTIALS_SLUG,
    where: { name: { like: credentialName } },
    pagination: false,
    depth: 0,
    overrideAccess: true,
    req,
  } as any);
  const taken = new Set(docs.map((doc: any) => doc.name));
  for (let number = 1; number <= MAX_NAMES; number += 1) {
    const name = number === 1 ? credentialName : `${credentialName}-${number}`;
    if (!taken.has(name)) {
      return name;
    }
  }
  throw new Error("No free name");
};

/** What is wrong with a name that somebody chose, before anything is tested. */
const nameProblem = async (
  req: PayloadRequest,
  name: string,
): Promise<{ status: number; message: string } | null> => {
  const valid = ValidateCredentialName(name, true);
  if (valid !== true) {
    return { status: 400, message: valid };
  }
  const { docs } = await req.payload.find({
    collection: PIPELINE_CREDENTIALS_SLUG,
    where: { name: { equals: name } },
    limit: 1,
    pagination: false,
    depth: 0,
    overrideAccess: true,
    req,
  } as any);
  return docs.length
    ? {
        status: 409,
        message: `There is already a credential with the name \`${name}\`. Choose another name.`,
      }
    : null;
};

const problems = (
  res: Response,
  status: number,
  errors: { code: string; message: string; path?: string }[],
) => {
  res.status(status).json({ errors });
};

/**
 * Body: { guide, id?, name?, answers, withoutTest? }. Tests the answers, then
 * saves them as a credential like any other. Without a name, a new one gets
 * the name of the guide. The answer never has a secret.
 */
const connect = async (req: PayloadRequest, res: Response): Promise<void> => {
  res.set("Cache-Control", "no-store");
  if (!req.user) {
    return Fail(res, 401, "unauthorized", "Authentication required");
  }
  const body = (req.body || {}) as Record<string, any>;
  const guide = SetupGuideOf(body.guide);
  if (!guide) {
    return Fail(res, 400, "invalid", "There is no such guide.", "guide");
  }
  const id = body.id === undefined ? undefined : String(body.id);
  const { access } =
    req.payload.collections[PIPELINE_CREDENTIALS_SLUG as any].config;
  const local = { overrideAccess: false, user: req.user, depth: 0, req };
  let doc: any;
  if (id) {
    doc = await req.payload.findByID({
      collection: PIPELINE_CREDENTIALS_SLUG,
      id,
      disableErrors: true,
      ...local,
    } as any);
    if (!doc) {
      return Fail(
        res,
        404,
        "not_found",
        "There is no such credential that you can use.",
      );
    }
    if (doc.guide !== guide.id) {
      return Fail(
        res,
        409,
        "conflict",
        "This credential was made for something else.",
      );
    }
  } else if (!(await access.create({ req } as any))) {
    return Fail(
      res,
      403,
      "forbidden",
      "You may not make credentials. Ask an administrator of Mzinga.",
    );
  }
  const given =
    body.answers && typeof body.answers === "object" ? body.answers : {};
  const read = ReadAnswersOf(guide, given, { complete: true });
  if (read.problems.length) {
    return problems(
      res,
      400,
      read.problems.map(({ box, message }) => ({
        code: "invalid",
        message,
        path: box,
      })),
    );
  }
  const { answers } = read;
  // The name of a credential never changes, so only a new one takes it.
  const name = doc ? "" : String(body.name ?? "").trim();
  const wrongName = name ? await nameProblem(req, name) : null;
  if (wrongName) {
    return problems(res, wrongName.status, [
      { code: "invalid", message: wrongName.message, path: "name" },
    ]);
  }
  const tested = body.withoutTest !== true;
  let message = "Saved without a test.";
  if (tested) {
    const result = await TestSetup(guide.id, answers);
    if (result.ok === false) {
      return problems(res, 422, [
        { code: "refused", message: result.message, path: result.box },
      ]);
    }
    message = result.message;
  }
  const data = {
    ...guide.credential(answers),
    guide: guide.id,
    guideAnswers: WithoutSecrets(guide, answers),
  };
  req.context[TESTED_CONTEXT] = tested;
  try {
    const saved: any = await (doc
      ? req.payload.update({
          collection: PIPELINE_CREDENTIALS_SLUG,
          id: doc.id,
          data,
          ...local,
        } as any)
      : req.payload.create({
          collection: PIPELINE_CREDENTIALS_SLUG,
          data: {
            ...data,
            name: name || (await freeName(req, guide)),
            type: guide.type,
          },
          ...local,
        } as any));
    res.json({ id: saved.id, name: saved.name, tested, message });
  } catch (error) {
    if (SendQuestion(res, error)) {
      return;
    }
    const { status, message: text, data: fields } = error as any;
    if (Array.isArray(fields) || (status >= 400 && status < 600)) {
      return problems(
        res,
        status || 400,
        Array.isArray(fields) && fields.length
          ? fields.map((field: any) => ({
              code: "invalid",
              message: String(field.message),
              ...(field.field === "name" ? { path: "name" } : {}),
            }))
          : [{ code: "invalid", message: String(text) }],
      );
    }
    MZingaLogger.Instance?.error(
      `[PIPELINES] Guided setup not saved: ${(error as Error)?.name}`,
    );
    Fail(res, 500, "error", "It could not be saved. Try again.");
  } finally {
    delete req.context[TESTED_CONTEXT];
  }
};

export const CONNECT_ENDPOINT = {
  path: "/connect",
  method: "post",
  handler: connect,
} as Endpoint;
