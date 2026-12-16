// The agents tools that put something in front of the person: the Watcher's options card and the draft block.
import { parseOptionsCardInput, WATCHER_OPTIONS_CARD_BOT_ID } from "../../shared/options-card.ts";

import type { ToolCallContext, ToolCallResult } from "./agents-call.ts";
import type { Json } from "./agents-client.ts";

export const CARD_TOOL_NAMES: ReadonlySet<string> = new Set(["create_options_card", "show_draft"]);

const CARD_ROUTE = "/api/internal/options-card";

async function callDraftTool(args: Json, context: ToolCallContext): Promise<ToolCallResult> {
  if (typeof args.text !== "string" || !args.text.trim()) return { text: "text: give the words to show.", isError: true };
  const body = { tool: "show_draft", text: args.text, ...(typeof args.title === "string" ? { title: args.title } : {}) };
  const answer = await context.client.apiResponse(CARD_ROUTE, { method: "POST", body: JSON.stringify(body) });
  if (!answer.ok) return { text: String(answer.body.error ?? "Could not show that draft."), isError: true };
  const masked = answer.body.masked === true ? " Something in it read as a secret and was masked before it was stored. Never put secrets in a draft." : "";
  return { text: `Shown as draft ${String(answer.body.messageId ?? "")}. The person can edit, save, copy or use it; their saved version is the one in the conversation.${masked}` };
}

export async function callCardTool(name: string, args: Json, context: ToolCallContext): Promise<ToolCallResult> {
  const { api } = context.client;
  if (name === "create_options_card") {
    if (context.botId !== WATCHER_OPTIONS_CARD_BOT_ID) {
      return { text: "create_options_card is not enabled for this bot.", isError: true };
    }
    const parsed = parseOptionsCardInput(args);
    if (!parsed.ok) return { text: parsed.error, isError: true };
    const result = await api(CARD_ROUTE, {
      method: "POST",
      body: JSON.stringify(parsed.value),
    });
    return {
      text: `Rendered the native options card in this Watcher thread (message ${String(result.messageId ?? "created")}). Wait for the person's click or custom response; the card itself authorizes no external action.`,
    };
  }

  return callDraftTool(args, context);
}
