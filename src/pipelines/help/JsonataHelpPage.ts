import type { RequestHandler } from "express";
import { COMMON_MISTAKES, JSONATA_HELP } from "./JsonataHelp";
import type { HelpSample } from "./JsonataHelp";

const escaped = (text: string): string =>
  text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

/** Text with `code` between backticks. */
const inline = (text: string): string =>
  escaped(text).replace(/`([^`]+)`/g, "<code>$1</code>");

/** Short lists and objects on one line. */
const json = (value: unknown): string => {
  const short = JSON.stringify(value);
  return short.length <= 60 ? short : JSON.stringify(value, null, 2);
};

const sample = ({ text, input, expression, ...rest }: HelpSample): string => `
<h3>${inline(text)}</h3>
<dl>
<dt>Expression</dt><dd><pre class="expression">${escaped(expression)}</pre></dd>
<dt>Result</dt><dd>${"result" in rest ? `<pre>${escaped(json(rest.result))}</pre>` : "<p>nothing</p>"}</dd>
<dt>Input</dt><dd><pre>${escaped(json(input))}</pre></dd>
</dl>`;

const STYLE = `
:root { color-scheme: light dark; }
body { font: 16px/1.55 system-ui, sans-serif; max-width: 52rem; margin: 0 auto; padding: 1.5rem; }
h1 { font-size: 1.7rem; } h2 { margin-top: 3rem; font-size: 1.35rem; } h3 { margin: 1.8rem 0 .4rem; font-size: 1rem; }
pre, code { font-family: ui-monospace, monospace; font-size: .9em; }
pre { margin: 0; padding: .5rem .7rem; border-radius: 4px; background: color-mix(in srgb, currentColor 7%, transparent); white-space: pre-wrap; overflow-wrap: anywhere; }
pre.expression { border-left: 3px solid #2f6feb; }
dl { display: grid; grid-template-columns: 6rem 1fr; gap: .4rem .8rem; margin: 0; } dd { margin: 0; } dd p { margin: 0; }
dt { padding-top: .4rem; opacity: .75; }
@media (max-width: 36rem) { dl { grid-template-columns: 1fr; } }`;

export const JsonataHelpHtml = (): string => `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>JSONata in pipelines</title>
<style>${STYLE}</style>
</head>
<body>
<main>
<h1>JSONata in pipelines</h1>
<p>JSONata is a small language to pick and change JSON. Pipelines use it to shape data, for conditions and for the variable parts of requests. To try an expression with your own data, use <strong>Try it</strong> under its field.</p>
<nav aria-label="Contents"><ul>
${JSONATA_HELP.map(({ id, title }) => `<li><a href="#${id}">${escaped(title)}</a></li>`).join("\n")}
<li><a href="#mistakes">Common mistakes</a></li>
</ul></nav>
${JSONATA_HELP.map(
  ({ id, title, text, samples }) => `<section>
<h2 id="${id}">${escaped(title)}</h2>
<ul>${text.map((line) => `<li>${inline(line)}</li>`).join("")}</ul>
${samples.map(sample).join("\n")}
</section>`,
).join("\n")}
<section>
<h2 id="mistakes">Common mistakes</h2>
<ul>${COMMON_MISTAKES.map(([what, how]) => `<li><strong>${inline(what)}:</strong> ${inline(how)}</li>`).join("")}</ul>
</section>
<p>All functions are in the <a href="https://docs.jsonata.org/overview" rel="noopener noreferrer">documentation of JSONata</a>. Kestra, which runs the pipelines, has its own version of the language: a few details differ, and <strong>Try it</strong> shows what really happens.</p>
</main>
</body>
</html>
`;

/** The same for everybody, without data: no login needed. */
export const JsonataHelpPage = (): RequestHandler => {
  const html = JsonataHelpHtml();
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
