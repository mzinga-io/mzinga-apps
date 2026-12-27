import { Connector, field, needed, part } from "./Connector";

const CHANNELS = `"/teams/" & ${part("team")} & "/channels"`;
const MESSAGES = `${CHANNELS} & "/" & ${part("channel")} & "/messages"`;

const team = needed("team", "Team", { description: "ID." });
const channel = needed("channel", "Channel", { description: "ID." });
const pages = {
  type: "address",
  items: "value",
  next: "@odata.nextLink",
} as const;
const GRAPH =
  "Type oauth2: a Microsoft Entra application with the scope https://graph.microsoft.com/.default and leave to read the channel messages.";

export const Teams: Connector = {
  label: "Microsoft Teams: read",
  defaultUrl: "https://graph.microsoft.com/v1.0",
  urlHelp: "Leave empty",
  signIn: GRAPH,
  operations: {
    listMessages: {
      label: "Read the messages of a channel",
      method: "GET",
      fields: [team, channel],
      path: MESSAGES,
      query: '(0).{ "$top": 50 }',
      pages,
    },
    listReplies: {
      label: "Read the replies to a message",
      method: "GET",
      fields: [
        team,
        channel,
        needed("message", "Message", { description: "ID." }),
      ],
      path: `${MESSAGES} & "/" & ${part("message")} & "/replies"`,
      query: '(0).{ "$top": 50 }',
      pages,
    },
    listChannels: {
      label: "Read the channels of a team",
      method: "GET",
      fields: [team],
      path: CHANNELS,
      pages,
    },
  },
};

/**
 * Microsoft Graph lets only a signed-in person send to a channel, not an
 * application: a pipeline sends through a workflow of the channel instead.
 */
export const TeamsWorkflow: Connector = {
  label: "Microsoft Teams: send",
  urlHelp:
    "The address of a workflow with the trigger “When a Teams webhook request is received”, without &sig=… at its end",
  signIn:
    "Type api-key, sent as the query parameter sig: the value after sig= in the address of the workflow.",
  operations: {
    sendMessage: {
      label: "Send a message to the channel",
      description:
        "Teams confirms that the workflow got the message, not that it is in the channel.",
      method: "POST",
      answer: "text",
      fields: [
        field("title", "Title"),
        needed("text", "Text", {
          kind: "long",
          description: "Simple Markdown, at most 28 KB with the title.",
        }),
      ],
      body: `(0).{ "type": "message", "attachments": [(0).{ "contentType": "application/vnd.microsoft.card.adaptive", "contentUrl": null, "content": (0).{ "$schema": "http://adaptivecards.io/schemas/adaptive-card.json", "type": "AdaptiveCard", "version": "1.2", "body": [$exists($f_title) ? (0).{ "type": "TextBlock", "text": $f_title, "weight": "Bolder", "size": "Medium", "wrap": true }, (0).{ "type": "TextBlock", "text": $f_text, "wrap": true }] } }] }`,
    },
  },
};
