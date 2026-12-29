import type { McpLevel } from "../McpSettings";

/**
 * Sign-in of an assistant with a person's own account (decision MCP10). Also
 * bundled in the admin UI: keep it free of Node imports.
 */
export const ASSISTANTS_SLUG = "mcp-assistants";
/** The page that asks, in the backoffice; the ID of the request follows. */
export const ASSISTANT_PATH = "/connect-assistant";
/** Under the API route: the page reads the request there and answers it. */
export const SIGN_IN_PATH = "/mcp/sign-in";

export const LEVEL_TEXTS: {
  value: Exclude<McpLevel, "none">;
  label: string;
  description: string;
}[] = [
  {
    value: "read",
    label: "Only look",
    description: "It sees what you see. It changes nothing.",
  },
  {
    value: "content",
    label: "Look and change content",
    description: "It can also change the content that you can change.",
  },
  {
    value: "administration",
    label: "Everything that you can do",
    description:
      "Also roles, access rules, event subscriptions and pipelines. It shows each change before it makes it.",
  },
];

/** What the page needs to ask. */
export type SignInQuestion = {
  /** The name that the assistant gives itself: nobody checked it. */
  name: string;
  /** The site that the assistant belongs to: this is checked. */
  site: string;
  /** Where the answer goes. */
  returnsTo: string;
  /** The answer goes to a program on the person's own computer. */
  onThisComputer: boolean;
  levels: McpLevel[];
  account: string;
};
