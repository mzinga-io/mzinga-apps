import fs from "fs";
import path from "path";
import type { Request, Response, NextFunction } from "express";

/** `vs/nls/lang/<lang>.js` under the served `monaco-editor` package. */
export const MONACO_LANGUAGE_FILE =
  /^\/min\/vs\/nls\/lang\/([a-z]{2}(?:-[a-z]{2})?)\.js$/i;

/**
 * Monaco 0.58's translation files only set globals, but the AMD loader the
 * admin UI uses (core's I18n sets `vs/nls` to the browser language) waits for
 * a module definition: with a non-English browser, every code and JSON editor
 * stayed on its loading placeholder. The file is served with an empty AMD
 * module appended.
 */
export const AsAmdModule = (source: string) =>
  `${source}\n;define([], function () { return {}; });\n`;

export const MonacoLanguageFiles = (monacoDir: string) => {
  const cache = new Map<string, string>();
  return (req: Request, res: Response, next: NextFunction) => {
    const match = MONACO_LANGUAGE_FILE.exec(req.path);
    if (!match) {
      return next();
    }
    const lang = match[1].toLowerCase();
    let body = cache.get(lang);
    if (body === undefined) {
      const file = path.join(
        monacoDir,
        "min",
        "vs",
        "nls",
        "lang",
        `${lang}.js`,
      );
      if (!fs.existsSync(file)) {
        return next();
      }
      body = AsAmdModule(fs.readFileSync(file, "utf8"));
      cache.set(lang, body);
    }
    res.type("application/javascript").send(body);
  };
};
