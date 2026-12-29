import type { RequestHandler } from "express";
import { Escaped, HelpDocument, Inline, ServeHelp } from "../../help/HelpHtml";
import { COMMON_MISTAKES, JSONATA_HELP } from "./JsonataHelp";
import type { HelpSample } from "./JsonataHelp";

/** Short lists and objects on one line. */
const json = (value: unknown): string => {
  const short = JSON.stringify(value);
  return short.length <= 60 ? short : JSON.stringify(value, null, 2);
};

const sample = ({ text, input, expression, ...rest }: HelpSample): string => `
<h3>${Inline(text)}</h3>
<dl>
<dt>Expression</dt><dd><pre class="expression">${Escaped(expression)}</pre></dd>
<dt>Result</dt><dd>${"result" in rest ? `<pre>${Escaped(json(rest.result))}</pre>` : "<p>nothing</p>"}</dd>
<dt>Input</dt><dd><pre>${Escaped(json(input))}</pre></dd>
</dl>`;

export const JsonataHelpHtml = (): string =>
  HelpDocument(
    "JSONata in pipelines",
    `<p>JSONata is a small language to pick and change JSON. Pipelines use it to shape data, for conditions and for the variable parts of requests. To try an expression with your own data, use <strong>Try it</strong> under its field.</p>
<nav aria-label="Contents"><ul>
${JSONATA_HELP.map(({ id, title }) => `<li><a href="#${id}">${Escaped(title)}</a></li>`).join("\n")}
<li><a href="#mistakes">Common mistakes</a></li>
</ul></nav>
${JSONATA_HELP.map(
  ({ id, title, text, samples }) => `<section>
<h2 id="${id}">${Escaped(title)}</h2>
<ul>${text.map((line) => `<li>${Inline(line)}</li>`).join("")}</ul>
${samples.map(sample).join("\n")}
</section>`,
).join("\n")}
<section>
<h2 id="mistakes">Common mistakes</h2>
<ul>${COMMON_MISTAKES.map(([what, how]) => `<li><strong>${Inline(what)}:</strong> ${Inline(how)}</li>`).join("")}</ul>
</section>
<p>All functions are in the <a href="https://docs.jsonata.org/overview" rel="noopener noreferrer">documentation of JSONata</a>. Kestra, which runs the pipelines, has its own version of the language: a few details differ, and <strong>Try it</strong> shows what really happens.</p>`,
  );

export const JsonataHelpPage = (): RequestHandler =>
  ServeHelp(JsonataHelpHtml());
