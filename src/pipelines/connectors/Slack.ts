import { Connector, field, needed } from "./Connector";

const channel = needed("channel", "Channel", {
  description: "ID, e.g. C0123456789.",
});
const pages = {
  type: "cursor",
  next: "response_metadata.next_cursor",
  parameter: "cursor",
} as const;

export const Slack: Connector = {
  label: "Slack",
  defaultUrl: "https://slack.com/api",
  urlHelp: "Leave empty",
  signIn: "Type bearer: the bot token of a Slack app in your workspace.",
  // Slack answers 200 to a request it refuses.
  failure: "body.ok = false ? $string(body.error)",
  operations: {
    sendMessage: {
      label: "Send a message",
      method: "POST",
      fields: [
        channel,
        needed("text", "Text", {
          kind: "long",
          description: "Slack's own markup, e.g. *bold*.",
        }),
        field("thread", "Answer to", {
          description: "The ts of a message, to answer in its thread.",
        }),
        field("blocks", "Blocks", {
          kind: "object",
          description: "A list of Slack blocks; the text is then the preview.",
        }),
      ],
      path: '"/chat.postMessage"',
      body: '(0).{ "channel": $f_channel, "text": $f_text, "thread_ts": $f_thread, "blocks": $f_blocks }',
    },
    listMessages: {
      label: "Read the messages of a channel",
      method: "GET",
      fields: [
        channel,
        field("oldest", "Since", {
          description:
            "Seconds since 1970, e.g. JSONata $string($floor($millis() / 1000) - 86400) for one day.",
        }),
      ],
      path: '"/conversations.history"',
      query: '(0).{ "channel": $f_channel, "oldest": $f_oldest, "limit": 200 }',
      pages: { ...pages, items: "messages" },
    },
    listReplies: {
      label: "Read a thread",
      method: "GET",
      fields: [
        channel,
        needed("thread", "Message", {
          description: "The ts of the first message.",
        }),
      ],
      path: '"/conversations.replies"',
      query: '(0).{ "channel": $f_channel, "ts": $f_thread, "limit": 200 }',
      pages: { ...pages, items: "messages" },
    },
    listChannels: {
      label: "Read the channels",
      method: "GET",
      fields: [],
      path: '"/conversations.list"',
      query: '(0).{ "limit": 200, "exclude_archived": "true" }',
      pages: { ...pages, items: "channels" },
    },
  },
};
