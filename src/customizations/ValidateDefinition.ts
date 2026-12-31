import collectionSchema from "mzinga/dist/collections/config/schema";
import sanitizeCollection from "mzinga/dist/collections/config/sanitize";
import { validateCollection } from "mzinga/dist/config/validate";
import type { Payload } from "mzinga";
import { APIError } from "mzinga/errors";
import type { PayloadRequest } from "mzinga/types";
import { ConfigUtils } from "../utils/ConfigUtils";
import { CollectionCatalog } from "../utils/CollectionCatalog";
import { RolesRegistry } from "../utils/RolesRegistry";
import { SlugUtils } from "../utils/SlugUtils";
import {
  CUSTOM_ENTITIES_SLUG,
  IMPORTED_SLUGS_CONTEXT,
} from "./CustomEntitiesConstants";
import { ToCollectionConfig } from "./DefinitionConfig";
import {
  DataNames,
  type DefinitionProblem,
  DescribeDetail,
  DidYouMean,
  FindFieldProblems,
} from "./DefinitionProblems";
import { DefinitionReferences } from "./LiveCustomEntities";

type DefinitionData = {
  name?: string;
  slug?: string;
  _status?: string;
  jsonDefinition?: { json?: Record<string, any>; [key: string]: unknown };
};

/**
 * Two definitions with the same slug would replace each other: only one is
 * served, and which one depends on the order they're read in. Definitions
 * that already share a slug can still be edited, so that they can be renamed.
 */
const RefuseDuplicate = async (
  req: PayloadRequest,
  slug: string,
  original: { id?: string | number; slug?: string } | undefined,
) => {
  if (original?.slug === slug) {
    return;
  }
  const { docs } = await req.payload.find({
    collection: CUSTOM_ENTITIES_SLUG,
    depth: 0,
    limit: 1,
    overrideAccess: true,
    req,
    where: {
      and: [
        { slug: { equals: slug } },
        ...(original?.id ? [{ id: { not_equals: original.id } }] : []),
      ],
    },
  });
  if (docs.length) {
    const name = (docs[0] as { name?: string }).name;
    throw new APIError(
      `The slug "${slug}" is already used by the custom entity "${name || slug}". Edit that one, or choose another name or slug.`,
      409,
      undefined,
      true,
    );
  }
};

/** A definition with mistakes: all of them, for the form and for the APIs. */
export class DefinitionError extends APIError<any> {
  constructor(public readonly problems: DefinitionProblem[]) {
    const lines = problems.map(({ message }) => message);
    super(
      lines.length === 1
        ? lines[0]
        : `The definition has ${lines.length} mistakes. ${lines.join(" ")}`,
      400,
      // The form shows it next to the editor.
      [{ field: "jsonDefinition", message: lines.join("\n") }],
      true,
    );
  }
}

type Json = Record<string, any>;

/** Names an extension can't use: those of the collection and of its other extensions. */
const TakenNames = (
  payload: Payload,
  target: string,
  hiddenFields: string[],
  others: Json[],
): Set<string> => {
  const hidden = new Set<string>(hiddenFields);
  others.forEach((other) =>
    (other.extends.hiddenFields || []).forEach((n: string) => hidden.add(n)),
  );
  // The running collection already has the fields of the extensions.
  const fields = (CollectionCatalog.FieldsBeforeExtensions(target) ||
    payload.config.collections?.find((c) => c.slug === target)?.fields ||
    []) as Json[];
  return new Set([
    ...DataNames(fields.filter((f) => !hidden.has(f.name))),
    ...others.flatMap((other) => DataNames(other.extends.fields)),
  ]);
};

/**
 * Every mistake in a definition. `id` is the stored definition it belongs to,
 * `alsoKnown` slugs that will exist when it is loaded.
 */
export const FindDefinitionProblems = async (
  payload: Payload,
  definition: Json,
  {
    slug,
    id,
    req,
    alsoKnown = [],
  }: {
    slug: string;
    id?: string | number;
    req?: PayloadRequest;
    alsoKnown?: string[];
  },
): Promise<DefinitionProblem[]> => {
  const json: Json = JSON.parse(JSON.stringify({ ...definition, slug }));
  const extension = json.extends;
  if (extension !== undefined && !isObject(extension)) {
    return [
      {
        path: "extends",
        message:
          '"extends" must be an object with "collection", the slug of the collection to change.',
      },
    ];
  }
  const problems: DefinitionProblem[] = [];
  const utils = new ConfigUtils(payload.config.collections);
  const unknownRoles = utils.GetUnknownRoles(json as any);
  if (unknownRoles.length) {
    problems.push({
      path: extension ? "extends.accessByRoles" : "accessByRoles",
      message:
        `Unknown role(s) in accessByRoles: ${unknownRoles.join(", ")}. ` +
        `Use a built-in role or create the role in Admin > Roles first.`,
    });
  }

  const known = new Set([
    ...Object.keys(payload.collections || {}),
    ...(payload.config.collections || []).map((c) => c.slug),
    ...alsoKnown,
    ...(extension ? [] : [slug]),
  ]);
  let others: Json[] = [];
  const isUnknown = (s: string) => !known.has(s);
  if (
    extension ||
    Array.from(DefinitionReferences(json as any)).some(isUnknown)
  ) {
    // Definitions this instance doesn't serve (yet), drafts included: two
    // entities that point to each other couldn't be published otherwise.
    const { docs } = await payload.find({
      collection: CUSTOM_ENTITIES_SLUG,
      depth: 0,
      pagination: false,
      overrideAccess: true,
      ...(req ? { req } : {}),
    });
    const stored = docs as {
      id: string;
      slug?: string;
      jsonDefinition?: any;
    }[];
    stored.forEach((doc) => {
      const other = doc.jsonDefinition?.json;
      if (!other) return;
      if (!other.extends) {
        known.add(doc.slug || other.slug);
      } else if (
        doc.id !== id &&
        other.extends.collection === extension?.collection
      ) {
        others = [...others, other];
      }
    });
  }

  const target = extension?.collection;
  if (extension && (!target || !known.has(target))) {
    problems.push({
      path: "extends.collection",
      message: target
        ? `The collection to extend, "${target}", doesn't exist.${DidYouMean(String(target), known)}`
        : '"extends.collection" is missing: the slug of the collection to change.',
    });
  }

  // The settings of the collection, without its fields.
  const at = extension ? "extends.access" : "safeAccess";
  const access = (extension ? extension.access : json.safeAccess) ?? {};
  if (!isObject(access)) {
    problems.push({
      path: at,
      message: `"${at}" must be an object with a function for each operation.`,
    });
  } else {
    for (const [operation, value] of Object.entries(access)) {
      try {
        if (value) utils.TransformToAccess({ [operation]: value });
      } catch (error) {
        problems.push({
          path: `${at}.${operation}`,
          message: `The function in "${at}.${operation}" can't be read: ${(error as Error)?.message}.`,
        });
      }
    }
  }
  const fieldsPath = extension ? "extends.fields" : "fields";
  const fields = extension ? extension.fields : json.fields;
  if (extension ? fields && !Array.isArray(fields) : !Array.isArray(fields)) {
    problems.push({
      path: fieldsPath,
      message: `"${fieldsPath}" must be a list of fields.`,
    });
  }
  if (!problems.some(({ path }) => /^(extends|safeAccess)\b/.test(path))) {
    try {
      // An extension changes the collection it extends: here, only copies.
      const collections = (payload.config.collections || []).map((c) => ({
        ...c,
      }));
      const transformed = utils.TransformCollection(
        { ...payload.config, collections } as typeof payload.config,
        JSON.parse(
          JSON.stringify(
            extension
              ? { ...json, extends: { ...extension, fields: [] } }
              : { ...json, fields: [] },
          ),
        ),
      );
      const details = transformed
        ? collectionSchema.validate(transformed, {
            abortEarly: false,
            allowUnknown: false,
            stripUnknown: false,
          }).error?.details
        : undefined;
      for (const detail of details || []) {
        const message = DescribeDetail(detail, collectionSchema);
        problems.push({
          path: detail.path.join("."),
          message: `${message[0].toUpperCase()}${message.slice(1)}`,
        });
      }
    } catch (error) {
      problems.push({
        path: "",
        message: `The definition can't be read: ${(error as Error)?.message}.`,
      });
    }
  }

  problems.push(
    ...FindFieldProblems(fields, {
      collections: known,
      path: fieldsPath,
      transform: (field, nested) => utils.TransformToField(field, nested),
      ...(extension
        ? {
            taken: {
              collection: target,
              names: TakenNames(
                payload,
                target,
                extension.hiddenFields || [],
                others,
              ),
            },
          }
        : {}),
    }),
  );
  if (!problems.length && !extension) {
    // What is left: the way it is loaded, so that nothing is saved that can't be.
    try {
      const errors = validateCollection(
        sanitizeCollection(
          {
            ...payload.config,
            collections: Array.from(known, (s) => ({ slug: s, fields: [] })),
          } as any,
          utils.TransformCollection(
            payload.config,
            JSON.parse(JSON.stringify(ToCollectionConfig(json, slug))),
          ) as any,
        ),
      );
      errors.forEach((message) => problems.push({ path: "", message }));
    } catch (error) {
      problems.push({
        path: "",
        message: `The definition can't be loaded: ${(error as Error)?.message}`,
      });
    }
  }
  return problems;
};

const isObject = (value: unknown): value is Json =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);

const SameDefinition = (a: Json, b: Json | undefined) =>
  Boolean(b) &&
  JSON.stringify({ ...a, slug: undefined }) ===
    JSON.stringify({ ...b, slug: undefined });

/**
 * Checks a definition before it is saved (also without saving it, for the
 * management API's dry run) and writes the slug into it.
 */
export const ValidateDefinition = async <T extends DefinitionData>(
  req: PayloadRequest,
  data: T,
  original?: { id?: string | number } & DefinitionData,
): Promise<T> => {
  const { payload } = req;
  const json = data?.jsonDefinition?.json;
  if (!isObject(json)) {
    throw new APIError(
      'The definition is missing: send it as "jsonDefinition": { "json": { "fields": [...] } }.',
      400,
    );
  }
  const slug = data.slug || SlugUtils.Slugify(data.name);
  json.slug = slug;
  if (
    !json.extends &&
    (CollectionCatalog.IsBuiltIn(slug) ||
      (payload.collections?.[slug] && !CollectionCatalog.IsCustomEntity(slug)))
  ) {
    throw new APIError(
      `The slug "${slug}" is used by a built-in or plugin collection. Choose another name or slug.`,
      400,
    );
  }
  await RefuseDuplicate(req, slug, original);
  if (
    data._status === "draft" &&
    SameDefinition(json, original?.jsonDefinition?.json)
  ) {
    // One with an old mistake can still be taken offline.
    return data;
  }
  // Pick up roles created on other pods since the last refresh.
  await RolesRegistry.Refresh(payload);
  const problems = await FindDefinitionProblems(payload, json, {
    slug,
    id: original?.id,
    req,
    alsoKnown: (req.context?.[IMPORTED_SLUGS_CONTEXT] as string[]) || [],
  });
  if (problems.length) {
    throw new DefinitionError(problems);
  }
  return data;
};

/**
 * A collection can't be removed while others point to it: the definition
 * would be gone but the collection would stay until a restart.
 */
export const RefuseIfReferenced = async (
  req: PayloadRequest,
  doc: any,
): Promise<void> => {
  const json = doc?.jsonDefinition?.json;
  const slug = json?.slug || doc?.slug;
  if (!slug || json?.extends) {
    return;
  }
  const others = await req.payload.find({
    collection: CUSTOM_ENTITIES_SLUG,
    depth: 0,
    pagination: false,
    overrideAccess: true,
    where: { id: { not_equals: doc.id } },
    req,
  });
  const referencedBy = others.docs
    .map((other: any) => other?.jsonDefinition?.json)
    .filter((other) => other && DefinitionReferences(other).has(slug))
    .map((other) => other.slug || "(extension)");
  if (referencedBy.length) {
    throw new APIError(
      `"${slug}" is referenced by ${referencedBy.join(", ")}: remove those relationships first.`,
      400,
    );
  }
};
