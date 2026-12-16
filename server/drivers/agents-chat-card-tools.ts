// The tools that put something the person sees into the chat.
export const CHAT_CARD_TOOL_DEFINITIONS = [
  {
    name: "show_draft",
    description:
      "Show text you wrote for the person to reuse (a post, a message, a bio, copy) as a block in this chat they can edit in place, save, copy or move into their message box. Use it for text they will take somewhere else, not for answers. Their saved edits replace `text`; read the conversation for their version. Never put secrets in it. In rooms it is view-only.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        text: { type: "string", description: "The draft itself, plain text or markdown." },
        title: { type: "string", description: "Optional short name, such as \"LinkedIn post\"." },
      },
      required: ["text"],
    },
  },
];
