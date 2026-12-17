// The internal call behind message_person: there is one person here, and the message reaches their Inbox
// (place-inbox.ts). The bot and the conversation are the capability's, never a body field.
import type { ServerResponse } from "node:http";
import { z } from "zod";

import type { json as sendJson } from "../harness/http.ts";
import { PASS } from "../routes/table.ts";
import { messagePersonTarget, type MessagePersonBotsDeps } from "./message-person-bots.ts";
import type { PlaceInbox } from "./place-inbox.ts";
import { oneLine } from "./text-clip.ts";

export const MESSAGE_PERSON_PATH = "/api/internal/people/message";
export const MESSAGE_PERSON_MAX = 2_000;

const bodySchema = z.object({ to: z.string().trim().max(254).optional(), message: z.string().trim().min(1).max(MESSAGE_PERSON_MAX) }).strict();

export interface MessagePersonContext {
  method: string;
  path: string;
  res: ServerResponse;
  json: typeof sendJson;
  botId: string;
  threadId: string;
  readBody: () => Promise<unknown>;
}

export function createMessagePerson(deps: MessagePersonBotsDeps & { place: PlaceInbox }) {
  return async (ctx: MessagePersonContext): Promise<typeof PASS | void> => {
    if (ctx.path !== MESSAGE_PERSON_PATH) return PASS;
    if (ctx.method !== "POST") return ctx.json(ctx.res, 405, { error: "method not allowed" });
    const body = bodySchema.safeParse(await ctx.readBody());
    if (!body.success) return ctx.json(ctx.res, 400, { error: `message_person needs message (up to ${MESSAGE_PERSON_MAX} characters).` });
    const to = body.data.to ?? "";
    const target = to ? messagePersonTarget(deps, ctx.botId, ctx.threadId, to) : "person";
    if (target !== "person" && target) return ctx.json(ctx.res, 409, { error: target.refusal });
    const sent = deps.place.message(ctx.botId, ctx.threadId, body.data.message);
    // There is one person here: a name that is no bot's still reaches them, and the bot is told so, never left waiting on "Bob".
    const shown = JSON.stringify(oneLine(to, 80));
    const text = target === null && sent.status === 200 ? `No bot here is called ${shown}, and only the person you work for can be messaged from here, so this went to their own Inbox. ${sent.text}` : sent.text;
    return ctx.json(ctx.res, sent.status, sent.status === 200 ? { text } : { error: sent.text });
  };
}
