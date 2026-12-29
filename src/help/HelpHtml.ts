import type { RequestHandler } from "express";
import { HELP_TITLES, HelpPath } from "./HelpPaths";
import type { HelpId } from "./HelpPaths";

/**
 * What a help page says. In every text, `code` between backticks and
 * **bold** between asterisks; the rest is plain text.
 */
export type HelpTable = { head: string[]; rows: string[][] };
export type HelpExample = {
  title: string;
  /** A text as it is, or a value to show as JSON. */
  code: unknown;
};
export type HelpPart = {
  id: string;
  title: string;
  intro?: string;
  /** Numbered, in the order to do them. */
  steps?: string[];
  table?: HelpTable;
  points?: string[];
  /** Small headings above the steps, the table and the points. */
  headings?: { steps?: string; table?: string; points?: string };
  examples?: HelpExample[];
};
export type HelpContent = {
  id: HelpId;
  intro: string;
  parts: HelpPart[];
  /** Other help pages to read next. */
  related: HelpId[];
};

export const Escaped = (text: string): string =>
  text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

/** Text with `code` between backticks and **bold**, also around code. */
export const Inline = (text: string): string => {
  let isBold = false;
  return text
    .split(/(`[^`]+`|\*\*)/)
    .map((part) => {
      if (part === "**") {
        isBold = !isBold;
        return isBold ? "<strong>" : "</strong>";
      }
      return /^`[^`]+`$/.test(part)
        ? `<code>${Escaped(part.slice(1, -1))}</code>`
        : Escaped(part);
    })
    .join("");
};

const STYLE = `
:root { color-scheme: light dark; }
body { font: 16px/1.55 system-ui, sans-serif; max-width: 52rem; margin: 0 auto; padding: 1.5rem; }
h1 { font-size: 1.7rem; } h2 { margin-top: 3rem; font-size: 1.35rem; } h3 { margin: 1.8rem 0 .4rem; font-size: 1rem; }
pre, code { font-family: ui-monospace, monospace; font-size: .9em; }
pre { margin: 0; padding: .5rem .7rem; border-radius: 4px; background: color-mix(in srgb, currentColor 7%, transparent); white-space: pre-wrap; overflow-wrap: anywhere; }
pre.expression { border-left: 3px solid #2f6feb; }
li, p, td { overflow-wrap: anywhere; } li { margin: .25rem 0; }
.table { overflow-x: auto; margin: 1rem 0; }
table { border-collapse: collapse; width: 100%; } th, td { text-align: left; vertical-align: top; padding: .45rem .7rem .45rem 0; border-bottom: 1px solid color-mix(in srgb, currentColor 18%, transparent); }
td:first-child { min-width: 9rem; }
dl { display: grid; grid-template-columns: 6rem 1fr; gap: .4rem .8rem; margin: 0; } dd { margin: 0; } dd p { margin: 0; }
dt { padding-top: .4rem; opacity: .75; }
@media (max-width: 36rem) { dl { grid-template-columns: 1fr; } }`;

export const HelpDocument = (title: string, body: string): string =>
  `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${Escaped(title)}</title>
<style>${STYLE}</style>
</head>
<body>
<main>
<h1>${Escaped(title)}</h1>
${body}
</main>
</body>
</html>
`;

const heading = (text?: string): string =>
  text ? `<h3>${Inline(text)}</h3>\n` : "";
const list = (tag: "ol" | "ul", items: string[]): string =>
  `<${tag}>${items.map((item) => `<li>${Inline(item)}</li>`).join("\n")}</${tag}>`;

const table = ({ head, rows }: HelpTable): string =>
  `<div class="table"><table>
<thead><tr>${head.map((h) => `<th scope="col">${Inline(h)}</th>`).join("")}</tr></thead>
<tbody>${rows
    .map(
      (row) =>
        `<tr>${row.map((cell) => `<td>${Inline(cell)}</td>`).join("")}</tr>`,
    )
    .join("\n")}</tbody>
</table></div>`;

const example = ({ title, code }: HelpExample): string =>
  `<h3>${Inline(title)}</h3>
<pre>${Escaped(typeof code === "string" ? code : JSON.stringify(code, null, 2))}</pre>`;

export const HelpHtml = (page: HelpContent): string =>
  HelpDocument(
    HELP_TITLES[page.id],
    `<p>${Inline(page.intro)}</p>
<nav aria-label="Contents"><ul>
${page.parts.map(({ id, title }) => `<li><a href="#${id}">${Escaped(title)}</a></li>`).join("\n")}
</ul></nav>
${page.parts
  .map(
    (part) => `<section>
<h2 id="${part.id}">${Escaped(part.title)}</h2>
${[
  part.intro ? `<p>${Inline(part.intro)}</p>` : "",
  part.steps ? heading(part.headings?.steps) + list("ol", part.steps) : "",
  part.table ? heading(part.headings?.table) + table(part.table) : "",
  part.points ? heading(part.headings?.points) + list("ul", part.points) : "",
  ...(part.examples || []).map(example),
]
  .filter(Boolean)
  .join("\n")}
</section>`,
  )
  .join("\n")}
<nav aria-label="Other help pages">
<h2>See also</h2>
<ul>${page.related.map((id) => `<li><a href="${HelpPath(id)}">${Escaped(HELP_TITLES[id])}</a></li>`).join("\n")}
<li><a href="https://docs.mzinga.io" rel="noopener noreferrer">Documentation of Mzinga</a></li></ul>
</nav>`,
  );

/** The same for everybody, without data: no login needed. */
export const ServeHelp = (html: string): RequestHandler => {
  return (_req, res) => {
    res.set({
      "Cache-Control": "public, max-age=3600",
      "Content-Security-Policy":
        "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'self'; base-uri 'none'; form-action 'none'",
      "X-Content-Type-Options": "nosniff",
    });
    res.type("html").send(html);
  };
};
