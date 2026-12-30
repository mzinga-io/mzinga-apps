import { SafeUrl } from "../events/subscriptions/SubscriptionModel";
import { Refusal } from "./Refusal";

/** Fields of pipelines and credentials that hold an address. */
const URL_FIELDS = [
  "url",
  "address",
  "loginUrl",
  "storageAddress",
  "systemAddress",
  "tokenUrl",
];
const HIDDEN = "partOfUrlHidden";

/** No user name, query or fragment: those can hold a key (MCP6). */
export const IsPlainUrl = (value: string): boolean => {
  try {
    const { username, password, search, hash } = new URL(value);
    return !username && !password && !search && !hash;
  } catch {
    return false;
  }
};
const isUrl = (value: unknown): value is string => {
  try {
    return typeof value === "string" && Boolean(new URL(value));
  } catch {
    return false;
  }
};

const walk = (
  value: any,
  change: (url: string, field: string) => Record<string, unknown>,
): any => {
  if (Array.isArray(value)) {
    return value.map((item) => walk(item, change));
  }
  if (!value || typeof value !== "object") {
    return value;
  }
  return Object.fromEntries(
    Object.entries(value).flatMap(([key, item]) =>
      key === HIDDEN
        ? []
        : URL_FIELDS.includes(key) && isUrl(item)
          ? Object.entries(change(item, key))
          : [[key, walk(item, change)]],
    ),
  );
};

/** A copy where the private part of every address is left out. */
export const HideUrls = <T>(value: T): T =>
  walk(value, (url, field) =>
    IsPlainUrl(url)
      ? { [field]: url }
      : { [field]: SafeUrl(url), [HIDDEN]: true },
  );

/** Texts such as log messages: every address in them without its query. */
export const HideUrlsInText = (json: string): string =>
  json.replace(
    /(https?:\/\/)(?:[^\s"'\\<>/?#@]*@)?([^\s"'\\<>?#]*)(?:[?#][^\s"'\\<>]*)?/g,
    "$1$2",
  );

/**
 * What the caller sent, with the private part that they were not shown put
 * back. An address that has one is refused, and not repeated.
 */
export const RestoreUrls = <T>(sent: T, original: unknown): T => {
  const hidden = new Map<string, Set<string>>();
  walk(original, (url) => {
    if (!IsPlainUrl(url)) {
      const shown = SafeUrl(url);
      hidden.set(shown, (hidden.get(shown) || new Set()).add(url));
    }
    return {};
  });
  return walk(sent, (url, field) => {
    if (!IsPlainUrl(url)) {
      throw new Refusal(
        `${field}: the address has a user name, a query or a fragment. Those can hold a key. Put query parameters that aren't secret in the variable parts of the request, and secrets in a credential; or a person types the address in the backoffice.`,
      );
    }
    const known = [...(hidden.get(SafeUrl(url)) || [])];
    if (known.length > 1) {
      throw new Refusal(
        `${field}: two saved addresses differ only in the part that isn't shown here. A person must make this change in the backoffice.`,
      );
    }
    return { [field]: known[0] ?? url };
  });
};
