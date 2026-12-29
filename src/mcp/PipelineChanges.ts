import type { PayloadRequest } from "mzinga/types";
import {
  RefuseWhenUsed,
  TakeCredentialSecrets,
} from "../collections/PipelineCredentials";
import {
  CheckCredentials,
  CheckDefinition,
  SetOwner,
} from "../collections/Pipelines";
import {
  ALL_SECRET_FIELDS,
  ALL_SECRET_LISTS,
  CREDENTIAL_TYPES,
  type CredentialDoc,
  type CredentialType,
  CredentialUses,
  FieldsOfType,
  IsWaitingForSecret,
  PIPELINE_CREDENTIALS_SLUG,
} from "../pipelines/CredentialModel";
import { PIPELINES_SLUG } from "../pipelines/PipelineModel";
import {
  findOne,
  found,
  type Prepare,
  remove,
  required,
  write,
} from "./AdministrationChanges";
import {
  CONNECT_PATH,
  ReadAnswersOf,
  SETUP_GUIDES,
  SetupGuideOf,
} from "../pipelines/setup/SetupGuides";
import { DryRun } from "./DryRun";
import { HideUrls, RestoreUrls } from "./HiddenUrls";
import { Refusal } from "./Refusal";

const PIPELINE_FIELDS = [
  "name",
  "description",
  "enabled",
  "owner",
  "trigger",
  "steps",
  "publications",
  "onError",
];

/**
 * Without empty values, and without what Mzinga writes in a row itself: its ID,
 * and `blockName`, which repeats the whole address.
 */
const compact = (value: any, isRow = false): any => {
  if (Array.isArray(value)) {
    return value.map((item) => compact(item, true));
  }
  if (value && typeof value === "object" && !(value instanceof Date)) {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([key]) => !(isRow && ["id", "blockName"].includes(key)))
        .map(([key, item]) => [key, compact(item)])
        .filter(
          ([, item]) =>
            item !== null &&
            item !== undefined &&
            item !== "" &&
            !(Array.isArray(item) && !item.length),
        ),
    );
  }
  return value;
};

const pick = (doc: any, fields: string[]) =>
  Object.fromEntries(fields.map((field) => [field, doc?.[field]]));

/** The definition of a pipeline, as shown and as sent back. */
export const PipelineView = (doc: any) =>
  HideUrls(compact(pick(doc, PIPELINE_FIELDS)));

/** What differs, for a person to read: only the fields that change. */
const changesOf = (before: any, after: any) =>
  Object.fromEntries(
    [...new Set([...Object.keys(before || {}), ...Object.keys(after || {})])]
      .filter(
        (key) => JSON.stringify(before?.[key]) !== JSON.stringify(after?.[key]),
      )
      .map((key) => [
        key,
        { before: before?.[key] ?? null, after: after?.[key] ?? null },
      ]),
  );

const assertMay = async (
  req: PayloadRequest,
  slug: string,
  operation: "create" | "update" | "delete",
  id?: string,
) => {
  const { access } = (req.payload.collections as any)[slug].config;
  if (!(await access[operation]({ req, id }))) {
    throw new Refusal("You are not allowed to perform this action.");
  }
};

const waitingCredentials = async (
  req: PayloadRequest,
  pipeline: any,
): Promise<string[]> => {
  const names = [...new Set(CredentialUses(pipeline).map(({ name }) => name))];
  if (!names.length) {
    return [];
  }
  const { docs } = await req.payload.find({
    collection: PIPELINE_CREDENTIALS_SLUG,
    where: { name: { in: names } },
    depth: 0,
    pagination: false,
    overrideAccess: false,
    user: req.user,
  } as any);
  return (docs as unknown as CredentialDoc[])
    .filter(IsWaitingForSecret)
    .map(({ name }) => name);
};

// ---- Pipelines

export const PreparePipeline: Prepare = async (req, { action, id, value }) => {
  const doc = id ? await findOne(req, PIPELINES_SLUG, "id", id) : null;
  if (action === "delete" || id) {
    found(doc);
  }
  if (action === "delete") {
    await assertMay(req, PIPELINES_SLUG, "delete", id);
    return {
      preview: {
        operation: "delete",
        before: PipelineView(doc),
        ...(doc.enabled
          ? { note: "The pipeline is enabled: it stops starting." }
          : {}),
      },
      state: [doc.updatedAt, "delete"],
      apply: async () => {
        await remove(req, PIPELINES_SLUG, id);
        return { deleted: true };
      },
    };
  }
  const given = required(value);
  await assertMay(req, PIPELINES_SLUG, doc ? "update" : "create", id);
  if (!doc) {
    if (given.enabled) {
      throw new Refusal(
        "A new pipeline starts disabled. Save it without enabled, then enable it as a second change.",
      );
    }
    // Also why the code of a preview can't create it twice.
    if (
      given.name &&
      (await findOne(req, PIPELINES_SLUG, "name", given.name))
    ) {
      throw new Refusal(
        "There is already a pipeline with this name. Give its id to change it, or choose another name.",
      );
    }
  }
  const data = RestoreUrls(
    {
      ...Object.fromEntries(
        Object.entries(given).filter(([key]) => PIPELINE_FIELDS.includes(key)),
      ),
      ...(doc ? {} : { enabled: false }),
    },
    doc,
  );
  const saved = await DryRun(req, PIPELINES_SLUG, data, doc, {
    beforeValidate: [CheckDefinition],
    beforeChange: [SetOwner, CheckCredentials],
  });
  const before = doc && PipelineView(doc);
  const after = PipelineView({ ...doc, ...saved });
  const changes = changesOf(before, after);
  const operation = !doc
    ? "create"
    : Object.keys(changes).length
      ? "update"
      : "none";
  const waiting = await waitingCredentials(req, { ...doc, ...saved });
  const notes = [
    ...(after.enabled && !doc?.enabled
      ? ["The pipeline becomes active: it starts by itself from now on."]
      : []),
    ...(after.enabled && doc?.enabled
      ? ["The pipeline is active: the next run uses the change."]
      : []),
    ...(waiting.length
      ? [
          `It can't be enabled before a person enters the secret of: ${waiting.join(", ")}.`,
        ]
      : []),
  ];
  return {
    preview: {
      operation,
      ...(doc ? { changes } : { after }),
      ...(notes.length ? { notes } : {}),
    },
    state: [doc?.updatedAt, operation],
    apply: async () => {
      const result = await write(req, PIPELINES_SLUG, doc?.id, data);
      return {
        id: result.id,
        name: result.name,
        enabled: result.enabled === true,
      };
    },
  };
};

// ---- Pipeline credentials

const CREDENTIAL_FIELDS = ["name", "type", "description", "owner"];

/** Where a person finishes it: the steps of its guide, or the form. */
const pageFor = (req: PayloadRequest, doc: any): string => {
  const { serverURL, routes } = req.payload.config;
  return SetupGuideOf(doc.guide)
    ? `${serverURL}${routes.admin}${CONNECT_PATH}/${doc.id}`
    : addressOf(req, doc.id);
};

const addressOf = (req: PayloadRequest, id: string): string => {
  const { serverURL, routes } = req.payload.config;
  return `${serverURL}${routes.admin}/collections/${PIPELINE_CREDENTIALS_SLUG}/${id}`;
};

/** The names in a list of secrets, such as headers. */
const namesIn = (rows: unknown): string[] =>
  (Array.isArray(rows) ? rows : []).map((row) => String(row?.name ?? ""));

/** Everything but the secrets: only which are there and which are missing. */
export const CredentialView = (req: PayloadRequest, doc: any) => {
  const { settings, secretList } = FieldsOfType(doc.type);
  return {
    ...compact(pick(doc, CREDENTIAL_FIELDS)),
    settings: HideUrls(
      compact({
        ...pick(doc, settings),
        ...(secretList ? { [secretList]: namesIn(doc[secretList]) } : {}),
      }),
    ),
    ...(doc.guide
      ? {
          guide: doc.guide,
          answers: doc.guideAnswers || {},
          ...HideUrls(compact(pick(doc, ["systemAddress"]))),
        }
      : {}),
    ...(doc.testedAt ? { signInTestedAt: doc.testedAt } : {}),
    secrets: {
      entered: doc.storedSecrets || [],
      missing: doc.missingSecrets || [],
    },
    ...(doc.id ? { backofficeAddress: pageFor(req, doc) } : {}),
  };
};

const NO_SECRETS =
  "Secrets are never sent through here, and this one wasn't used. Save the credential without it: a person enters it in the backoffice. If it is a real secret, it is now in this conversation: replace it with a new one.";

/** The settings of a credential, never a secret. The error doesn't repeat it. */
const settingsFrom = (
  type: CredentialType,
  given: Record<string, any>,
): Record<string, any> => {
  const { settings, secretList } = FieldsOfType(type);
  const result: Record<string, any> = {};
  for (const [key, value] of Object.entries(given)) {
    if (ALL_SECRET_FIELDS.includes(key)) {
      throw new Refusal(NO_SECRETS);
    }
    if (ALL_SECRET_LISTS.includes(key) && key === secretList) {
      const rows = Array.isArray(value) ? value : [value];
      if (rows.some((row) => typeof row !== "string")) {
        throw new Refusal(
          `${key} is a list with only the names. ${NO_SECRETS}`,
        );
      }
      result[key] = rows.map((name) => ({ name }));
    } else if (settings.includes(key)) {
      result[key] = value;
    } else {
      throw new Refusal(
        `A credential of type ${type} has only these settings: ${[...settings, ...(secretList ? [secretList] : [])].join(", ")}.`,
      );
    }
  }
  return result;
};

/** What a guide makes of the answers, as far as they are there. */
const fromGuide = (
  guideId: unknown,
  given: unknown,
  doc: any,
): Record<string, any> => {
  const guide = SetupGuideOf(guideId);
  if (!guide) {
    throw new Refusal(
      `value.guide: one of ${SETUP_GUIDES.map(({ id }) => id).join(", ")}.`,
    );
  }
  if (doc && doc.guide !== guide.id) {
    throw new Refusal(
      "This credential was made another way: create a new one for the guide.",
    );
  }
  const answers = (given ?? {}) as Record<string, unknown>;
  if (typeof answers !== "object" || Array.isArray(answers)) {
    throw new Refusal("value.answers is an object.");
  }
  if (guide.boxes.some(({ name, secret }) => secret && name in answers)) {
    throw new Refusal(NO_SECRETS);
  }
  const { answers: clean, problems } = ReadAnswersOf(guide, {
    ...doc?.guideAnswers,
    ...answers,
  });
  if (problems.length) {
    throw new Refusal(
      problems.map((p) => `answers.${p.box}: ${p.message}`).join(" "),
    );
  }
  return {
    ...guide.credential(clean),
    guide: guide.id,
    guideAnswers: clean,
  };
};

export const PreparePipelineCredential: Prepare = async (
  req,
  { action, id: name, value },
) => {
  const doc = await findOne(req, PIPELINE_CREDENTIALS_SLUG, "name", name);
  const before = doc && CredentialView(req, doc);
  if (action === "delete") {
    found(doc);
    await assertMay(req, PIPELINE_CREDENTIALS_SLUG, "delete", doc.id);
    await RefuseWhenUsed({ id: doc.id, req } as any);
    return {
      preview: {
        operation: "delete",
        before,
        note: "Its secrets are removed for good.",
      },
      state: [doc.updatedAt, "delete"],
      apply: async () => {
        await remove(req, PIPELINE_CREDENTIALS_SLUG, doc.id);
        return { deleted: true };
      },
    };
  }
  const {
    type: sentType,
    settings = {},
    guide,
    answers,
    description,
    owner,
  } = required(value);
  if (guide && (sentType || Object.keys(settings).length)) {
    throw new Refusal(
      "With a guide, send only guide and answers: type and settings follow from them.",
    );
  }
  if (!guide && answers) {
    throw new Refusal("answers belong to a guide: name it in value.guide.");
  }
  const guided = guide ? fromGuide(guide, answers, doc) : {};
  const givenType = guide ? SetupGuideOf(guide)?.type : sentType;
  const type = (doc?.type ?? givenType) as CredentialType;
  if (!CREDENTIAL_TYPES.includes(type)) {
    throw new Refusal(`value.type: one of ${CREDENTIAL_TYPES.join(", ")}.`);
  }
  if (doc && givenType && givenType !== type) {
    throw new Refusal("The type can't be changed: create a new credential.");
  }
  await assertMay(
    req,
    PIPELINE_CREDENTIALS_SLUG,
    doc ? "update" : "create",
    doc?.id,
  );
  const data = RestoreUrls(
    {
      ...(doc ? {} : { name, type }),
      ...(description !== undefined ? { description } : {}),
      ...(owner !== undefined ? { owner } : {}),
      ...settingsFrom(type, settings),
      ...guided,
      ...(!doc || IsWaitingForSecret(doc) ? { secretLater: true } : {}),
    },
    doc,
  );
  let saved: Record<string, any>;
  try {
    saved = await DryRun(req, PIPELINE_CREDENTIALS_SLUG, data, doc, {
      beforeValidate: [TakeCredentialSecrets],
      beforeChange: [SetOwner],
    });
  } catch (error) {
    const fields: string[] = Array.isArray((error as any).data)
      ? (error as any).data.map(({ field }: any) => String(field))
      : [];
    if (
      doc &&
      fields.some((field) =>
        [...ALL_SECRET_FIELDS, ...ALL_SECRET_LISTS].includes(
          field.split(".")[0],
        ),
      )
    ) {
      throw new Refusal(
        `With this change the secret must be entered again, because it would go somewhere else or a new one is needed. A person makes it in the backoffice: ${pageFor(req, doc)}`,
      );
    }
    throw error;
  }
  const after = CredentialView(req, { ...doc, ...saved });
  const operation = !doc
    ? "create"
    : JSON.stringify(before) === JSON.stringify(after)
      ? "none"
      : "update";
  const { missing } = after.secrets;
  return {
    preview: {
      operation,
      before,
      after,
      ...(missing.length
        ? {
            note: `It is saved without its secret. A person must enter in the backoffice: ${missing.join(", ")}.`,
          }
        : {}),
    },
    state: [doc?.updatedAt, operation],
    apply: async () => {
      const result = await write(req, PIPELINE_CREDENTIALS_SLUG, doc?.id, data);
      const view = CredentialView(req, result);
      return {
        credential: view,
        ...(view.secrets.missing.length
          ? {
              nextStep: result.guide
                ? `Give the person this address, as a link: ${view.backofficeAddress}. The page shows every click, also in the other system, tests the sign-in and saves it. Wait until they say that it is done, then look at list_pipeline_credentials: signInTestedAt is there when it worked. Never ask for the token or key here.`
                : `A person opens ${view.backofficeAddress}, checks the servers, and enters: ${view.secrets.missing.join(", ")}. Never ask for it here.`,
            }
          : {}),
      };
    },
  };
};
