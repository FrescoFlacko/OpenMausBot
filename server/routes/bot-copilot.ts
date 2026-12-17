import type { CopilotStatusResponse, RestartCopilotResponse } from "../../shared/copilot-instance.ts";
import type { ProviderInstance } from "../contracts.ts";
import type { RequestAuth } from "../request-auth.ts";
import type { BotRecord } from "../store.ts";
import { PASS, type RouteHandler } from "./table.ts";

export interface BotCopilotRouteDeps {
  bot(id: string): BotRecord | null | undefined;
  levelOf(auth: RequestAuth, botId: string): string;
  /** Every GitHub Copilot instance: a bot may have run on any of them, and each keeps its own process for it. */
  copilotInstances(): ProviderInstance[];
  runsOnCopilot(bot: BotRecord): boolean;
  copilotHome(bot: BotRecord): string;
  workspace(bot: BotRecord): string;
  busy(botId: string): boolean;
  /** Drops the bot's saved engine sessions, so each of its conversations starts a new one. */
  resetSessions(botId: string): void;
}

const NOT_COPILOT = "This bot does not run on GitHub Copilot.";

function wantsReset(url: URL, body: unknown): boolean {
  const query = url.searchParams.get("resetSession");
  if (query !== null) return query === "true" || query === "1";
  return typeof body === "object" && body !== null && (body as { resetSession?: unknown }).resetSession === true;
}

export function createBotCopilotRoutes(deps: BotCopilotRouteDeps): RouteHandler {
  return async ({ req, res, url, path, method, auth, json, readBody }) => {
    const status = path.match(/^\/api\/bots\/([\w-]+)\/copilot-status$/);
    const restart = path.match(/^\/api\/bots\/([\w-]+)\/restart-copilot$/);
    const id = (status && method === "GET" ? status : restart && method === "POST" ? restart : null)?.[1];
    if (!id) return PASS;
    const bot = deps.bot(id);
    if (!bot || deps.levelOf(auth, bot.id) === "none") return json(res, 404, { error: "bot not found" });
    if (!deps.runsOnCopilot(bot)) return json(res, 409, { error: NOT_COPILOT });
    const copilotHome = deps.copilotHome(bot);

    if (status) {
      const processes = deps.copilotInstances().map((instance) => instance.botProcess?.(bot.id)).filter((one) => one !== undefined);
      const live = processes.find((one) => one.running);
      return json(res, 200, {
        copilotHome, running: Boolean(live), pid: live?.pid ?? null, workspace: deps.workspace(bot),
      } satisfies CopilotStatusResponse);
    }

    if (deps.levelOf(auth, bot.id) !== "edit") return json(res, 403, { error: "Only someone who can edit this bot can restart its Copilot." });
    const sessionReset = wantsReset(url, await readBody(req));
    if (deps.busy(bot.id)) return json(res, 409, { error: `${bot.name} is working. Stop its turn first, then restart Copilot.` });
    await Promise.all(deps.copilotInstances().map((instance) => instance.forgetBot?.(bot.id)));
    if (sessionReset) deps.resetSessions(bot.id);
    return json(res, 200, { ok: true, botId: bot.id, copilotHome, sessionReset } satisfies RestartCopilotResponse);
  };
}
