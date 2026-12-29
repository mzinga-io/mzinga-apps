import type { CollectionConfig } from "mzinga/types";
import { HelpInList } from "../components/HelpLink";
import { ASSISTANTS_SLUG } from "../mcp/signin/SignInModel";
import { MCP_LEVELS } from "../mcp/McpSettings";
import { Roles } from "../utils/AccessUtils";
import { Slugs } from "./Slugs";

const never = () => false;

/** Admins see every connection, a person only their own. */
const adminOrOwn: CollectionConfig["access"]["read"] = ({ req: { user } }) => {
  if (user?.roles?.includes(Roles.Admin)) {
    return true;
  }
  return user?.collection === Slugs.Users
    ? { user: { equals: user.id } }
    : false;
};

const readOnly = { admin: { readOnly: true } } as const;

/**
 * AI assistants that work with somebody's account (MCP10). Made by the sign-in
 * only. Deleting one ends its access at once. Has no token, not even hidden.
 */
const McpAssistants: CollectionConfig = {
  slug: ASSISTANTS_SLUG,
  labels: { singular: "Connected assistant", plural: "Connected assistants" },
  admin: {
    components: { BeforeListTable: [HelpInList("assistants")] },
    useAsTitle: "name",
    defaultColumns: ["name", "user", "level", "lastUsedAt", "createdAt"],
    group: "Admin",
    description:
      "AI assistants that work in Mzinga with a person's account. Delete one to disconnect it: its access ends at once. A new password disconnects all of them.",
  },
  access: {
    create: never,
    read: adminOrOwn,
    update: never,
    delete: adminOrOwn,
  },
  graphQL: false,
  fields: [
    { name: "name", type: "text", required: true, ...readOnly },
    {
      name: "user",
      type: "relationship",
      relationTo: Slugs.Users as any,
      required: true,
      index: true,
      maxDepth: 0,
      ...readOnly,
    },
    {
      name: "level",
      label: "May",
      type: "select",
      required: true,
      options: MCP_LEVELS.filter((level) => level !== "none").map((value) => ({
        value,
        label: {
          read: "Only look",
          content: "Look and change content",
          administration: "Everything the person can do",
        }[value as "read"],
      })),
      ...readOnly,
    },
    {
      name: "clientId",
      label: "Address of the assistant",
      type: "text",
      required: true,
      ...readOnly,
    },
    {
      name: "lastUsedAt",
      type: "date",
      admin: {
        readOnly: true,
        position: "sidebar",
        date: { pickerAppearance: "dayAndTime" },
      },
    },
    {
      name: "expiresAt",
      label: "Ends when unused",
      type: "date",
      admin: {
        readOnly: true,
        position: "sidebar",
        date: { pickerAppearance: "dayAndTime" },
      },
    },
    // Tells that the password is still the same one.
    { name: "accountMark", type: "text", hidden: true },
  ],
};

export default McpAssistants;
