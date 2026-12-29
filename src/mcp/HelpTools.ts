import { fromJsonSchema, type McpServer } from "@modelcontextprotocol/server";
import type { PayloadRequest } from "mzinga/types";
import { HELP_TITLES } from "../help/HelpPaths";
import { HELP_PAGES } from "../help/HelpPages";
import { COMMON_MISTAKES, JSONATA_HELP } from "../pipelines/help/JsonataHelp";
import { object, ReadTools, text } from "./AdministrationTools";
import { Refusal } from "./Refusal";

type Part = { id: string; title: string; [key: string]: unknown };

const PAGES: Record<string, { intro?: string; parts: Part[] }> = {
  ...Object.fromEntries(
    HELP_PAGES.map(({ id, intro, parts }) => [id, { intro, parts }]),
  ),
  jsonata: {
    parts: [
      ...(JSONATA_HELP as unknown as Part[]),
      {
        id: "common-mistakes",
        title: "Common mistakes",
        mistakes: COMMON_MISTAKES,
      },
    ],
  },
};

/** The help pages of the backoffice, one part at a time. They need no login. */
export const AddHelpTools = (server: McpServer, req: PayloadRequest) => {
  ReadTools(server, req)<{ page: string; part?: string }>(
    "read_help",
    "Read the help",
    "The help of Mzinga, with examples that work. Without part: the list of the parts of a page. Read it before you write a custom entity, an access rule, a pipeline, a credential or JSONata.",
    async (_req, { page, part }) => {
      const { intro, parts } = PAGES[page];
      if (!part) {
        return { intro, parts: parts.map(({ id, title }) => ({ id, title })) };
      }
      const found = parts.find(({ id }) => id === part);
      if (!found) {
        throw new Refusal(
          `There is no such part. ${page} has: ${parts.map(({ id }) => id).join(", ")}.`,
        );
      }
      return found;
    },
    fromJsonSchema(
      object(
        {
          page: { type: "string", enum: Object.keys(HELP_TITLES) },
          part: text("The id of a part"),
        },
        ["page"],
      ) as any,
    ),
  );
};
