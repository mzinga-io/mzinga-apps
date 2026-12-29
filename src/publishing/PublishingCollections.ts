import type { Access, CollectionConfig, Field, Where } from "mzinga/types";
import LanguagesField from "../components/fields/LanguagesField";
import PublishLanguageButton from "../components/PublishLanguageButton";
import { AccessUtils, HasAnyRole } from "../utils/AccessUtils";
import { MZingaLogger } from "../utils/MZingaLogger";
import { FieldsIn } from "../utils/FieldsIn";
import { PUBLISHED_LANGUAGES, PublishedCollection } from "./PublishByLanguage";
import { LanguagesEndpoint } from "./LanguagesEndpoint";

/** Asks for it in the definition: `"custom": { "publishByLanguage": true }`. */
const wantsIt = (collection: any): boolean =>
  collection?.custom?.publishByLanguage === true;

const hasLanguages = (field: any): boolean =>
  Boolean(field.localized) ||
  FieldsIn(field.fields).some(hasLanguages) ||
  (field.blocks || []).some((b: any) => FieldsIn(b.fields).some(hasLanguages));

/** What publishing needs to know of a collection; nothing when it publishes all languages together. */
export const PublishedCollectionOf = (
  config: any,
): PublishedCollection | undefined =>
  wantsIt(config) &&
  FieldsIn(config.fields).some((f) => f.name === PUBLISHED_LANGUAGES)
    ? { fields: config.fields, titleField: config.admin?.useAsTitle }
    : undefined;

/**
 * Whoever reads a site gets a document only in the languages it is published
 * in. Whoever works with the documents sees all of them.
 */
export const OnlyPublishedLanguages =
  (read: Access | undefined, titleField?: string): Access =>
  async (args) => {
    const { req } = args;
    const result = read ? await read(args) : Boolean(req.user);
    const { locale } = req as { locale?: string };
    if (!result || !locale || locale === "all" || locale === "*") {
      return result;
    }
    const { user } = req;
    if (
      user &&
      (result === true ||
        HasAnyRole(user, [
          ...AccessUtils.GetContentWriteRoles(),
          ...AccessUtils.GetAdminPanelRoles(),
        ]))
    ) {
      return result;
    }
    const inLanguage: Where = {
      or: [
        { [PUBLISHED_LANGUAGES]: { equals: locale } },
        // Published before 2.5: the languages with a title.
        {
          and: [
            { [PUBLISHED_LANGUAGES]: { exists: false } },
            ...(titleField ? [{ [titleField]: { exists: true } }] : []),
          ],
        },
      ],
    };
    return result === true ? inLanguage : { and: [result, inLanguage] };
  };

const LANGUAGE_FIELDS: Field[] = [
  {
    name: PUBLISHED_LANGUAGES,
    type: "text",
    hasMany: true,
    index: true,
    // Mzinga sets it when a language is published.
    access: { create: () => false, update: () => false },
    admin: { hidden: true },
  },
  {
    name: "languages",
    type: "ui",
    admin: { position: "sidebar", components: { Field: LanguagesField } },
  },
];

/** Before the config is built, so that core sees the fields as any other. */
export const PublishByLanguage = <T extends CollectionConfig>(
  collection: T,
): T => {
  if (!wantsIt(collection) || PublishedCollectionOf(collection)) {
    return collection;
  }
  const { versions } = collection;
  if (
    typeof versions !== "object" ||
    !versions?.drafts ||
    !FieldsIn(collection.fields).some(hasLanguages)
  ) {
    MZingaLogger.Instance?.warn(
      `[PUBLISHING] '${collection.slug}' publishes all languages together: custom.publishByLanguage needs versions with drafts, and a localized field.`,
    );
    return collection;
  }
  const { admin, access, endpoints } = collection;
  return {
    ...collection,
    fields: [...collection.fields, ...LANGUAGE_FIELDS],
    access: {
      ...access,
      read: OnlyPublishedLanguages(access?.read, admin?.useAsTitle),
    },
    admin: {
      ...admin,
      components: {
        ...admin?.components,
        edit: {
          PublishButton: PublishLanguageButton,
          ...admin?.components?.edit,
        },
      },
    },
    endpoints: [
      LanguagesEndpoint,
      ...(Array.isArray(endpoints) ? endpoints : []),
    ],
  };
};
