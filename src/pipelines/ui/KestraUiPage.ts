import crypto from "crypto";
import { KESTRA_UI_PATH } from "./KestraUiAccess";

/** Names of query parameters and response headers that carry a secret. */
export type SecretNames = { parameters: string[]; headers: string[] };

const HIDDEN = "[hidden]";

/**
 * Kestra's pages show text from events, and here they have the address of the
 * backoffice. So a script that gets into them must not run, and could call
 * nothing but Kestra: scripts come only from Kestra's files, requests go only
 * to this path, and the page can't open or frame another one.
 */
export const PagePolicy = (host: string, html: string): string => {
  const pages = `${host}${KESTRA_UI_PATH}`;
  const inline = Array.from(
    html.matchAll(/<script(?![^>]*\ssrc=)[^>]*>([\s\S]*?)<\/script>/g),
    ([, code]) =>
      `'sha256-${crypto.createHash("sha256").update(code).digest("base64")}'`,
  );
  return [
    "default-src 'none'",
    `script-src ${pages}/ui/ ${inline.join(" ")}`.trim(),
    `worker-src ${pages}/ui/ blob:`,
    `style-src ${pages}/ui/ 'unsafe-inline'`,
    `font-src ${pages}/ui/ data:`,
    `img-src ${pages}/ data: blob:`,
    `connect-src ${pages}/`,
    `manifest-src ${pages}/ui/`,
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
    "sandbox allow-scripts allow-same-origin allow-forms allow-downloads allow-modals",
  ].join("; ");
};

/**
 * Hides what is refused anyway: the menu, editing, evaluating expressions, and
 * the pages of the paid edition. Only looks: the rules don't depend on it.
 */
const STYLE = `<style>
#side-menu, .dock-toggle, .ks-topnavbar .star, #tab-edit, #tab-promote,
#tab-audit-logs, #tab-assets, .variable-explorer__panel--debug,
#topnav-actions-slot button:has(.pencil-icon) { display: none !important; }
.ks-topnavbar .ks-breadcrumb__leading, .ks-topnavbar .ks-breadcrumb__link { pointer-events: none; }
</style>`;

/** Kestra writes its own path into the page; its other files are relative. */
export const RewritePage = (html: string): string =>
  html
    .replace(/(["'])\/ui\//g, `$1${KESTRA_UI_PATH}/ui/`)
    .replace("</head>", `${STYLE}</head>`);

const escaped = (names: string[]) =>
  names.map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");

/** Keys sent as a query parameter and tokens from an answer's header are readable in the data of a run. */
export const HideSecrets = (text: string, names: SecretNames): string => {
  let result = text;
  if (names.parameters.length) {
    result = result.replace(
      new RegExp(
        `([?&](?:${escaped(names.parameters)})=)[^&\\s"'\\\\<>]+`,
        "g",
      ),
      `$1${HIDDEN}`,
    );
  }
  if (names.headers.length) {
    // Also inside a text that is JSON itself, with escaped quotes.
    result = result.replace(
      new RegExp(
        `(\\\\*")(${escaped(names.headers)})\\1(\\s*:\\s*)(\\[[^\\]]*\\]|\\\\*"[^"]*")`,
        "gi",
      ),
      (_all, quote, name, colon) =>
        `${quote}${name}${quote}${colon}${quote}${HIDDEN}${quote}`,
    );
  }
  return result;
};
