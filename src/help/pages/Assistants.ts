import type { HelpContent } from "../HelpHtml";

export const ASSISTANTS_HELP: HelpContent = {
  id: "assistants",
  intro:
    "An AI assistant, such as Claude, ChatGPT or the one in Visual Studio Code, can work in Mzinga for you. You ask in your own words, and it does the clicks. It works with your account, so it can never do more than you.",
  related: ["users", "roles", "api-clients", "audit-log"],
  parts: [
    {
      id: "connect",
      title: "Connect your assistant",
      intro:
        "An administrator must have turned it on for this Mzinga. If the address below answers “not found”, ask them.",
      points: [
        "**The address** is that of this backoffice with `/api/mcp` at the end, for example `https://admin.example.com/api/mcp`.",
        "**Claude Code:** type `claude mcp add --transport http mzinga https://admin.example.com/api/mcp` in a terminal. Then start `claude`, type `/mcp`, choose **mzinga** and log in.",
        "**Visual Studio Code:** open the command palette, choose **MCP: Add Server**, then **HTTP**, and paste the address.",
        "**Other assistants:** look in their settings for connectors, tools or MCP servers, and add the address. They must know the sign-in with a client ID metadata document. An assistant on the internet can only reach a Mzinga that is on the internet, too.",
        "**Your browser opens** with the login page of Mzinga. Log in as always, choose what the assistant may do, and click **Yes, connect it**. The assistant never sees your password.",
      ],
    },
    {
      id: "allow",
      title: "What it may do",
      table: {
        head: ["Choice", "Allows"],
        rows: [
          ["Only look", "Read what you can read. The safest choice to start"],
          [
            "Look and change content",
            "Also write drafts, upload files, publish and delete content",
          ],
          [
            "Everything that you can do",
            "Also administration, such as roles, users, custom entities and pipelines. It must show every change before it makes it",
          ],
        ],
      },
    },
    {
      id: "ask",
      title: "What you can ask",
      points: [
        "“Which stories about spring aren't published yet?”",
        "“Write an Italian version of the story Summer opening hours, and leave it as a draft.”",
        "“Create a collection for recipes with a name, minutes and a photo. Editors can write, everybody can read.”",
        "“Make a role for translators, who can only change stories.”",
        "“When a story is published, write a message in our Teams channel.”",
        "“Who changed the role of this user, and when?”",
        "The assistant sees every collection that you see, also custom entities made a minute ago.",
      ],
    },
    {
      id: "safe",
      title: "Stay safe",
      points: [
        "**Read before you say yes.** For administration the assistant shows what would change. Nothing happens before you agree.",
        "**Never type a password or a key in the chat.** For a connection with another system, the assistant gives you the address of a page in Mzinga. Type it there.",
        "**An assistant can be wrong,** and a text that it reads can try to mislead it. Give it no more rights than the work needs.",
        "**What it reads leaves Mzinga.** The company behind your assistant gets it. Ask first if you may use it with personal data.",
        "**Everything is written down.** The audit log has your name, and the name of the assistant.",
      ],
    },
    {
      id: "disconnect",
      title: "Disconnect it",
      points: [
        "Open **Admin > Connected assistants** and delete it there. Its access ends at once.",
        "A new password disconnects all your assistants. One that isn't used for 30 days ends by itself.",
      ],
    },
  ],
};
