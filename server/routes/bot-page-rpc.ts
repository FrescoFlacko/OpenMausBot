// mausbot.data (refused: this build has no Data engine), mausbot.state and mausbot.connectors for a bot's own page, on its
// rpc route once the route has checked the bot, the conversation and the row. Each answers only for what the page's current version declared (show_html `uses`).
import { APP_LIMITS } from "../../shared/app.ts";
import { pageConnectorTarget, pageMethodUse, pageUseRefusal, RPC_HOST_REFUSED, RPC_INVALID_PARAMS, type PageRpcMethod } from "../../shared/app-frame/bridge.ts";
import type { ChatApps } from "../chat-apps.ts";
import type { ConnectorGate } from "../connector-gate.ts";

export interface PageRpcDeps {
  apps: Pick<ChatApps, "declaredUses" | "declaredConnectors" | "states" | "paused">;
  connectors?: ConnectorGate;
}

export interface PageRpcAnswer {
  status: number;
  body: Record<string, unknown>;
}

const PAUSED = "This page waits while this computer is backed up. Try again in a moment.";
const answer = (body: Record<string, unknown>): PageRpcAnswer => ({ status: 200, body });
const refuse = (status: number, message: string, code = RPC_HOST_REFUSED): PageRpcAnswer => ({ status, body: { error: { code, message } } });

/** Who is looking at the page: the person whose own connections its connector calls use, and whether the bot runs changes
 * without asking in this conversation. */
export interface PageViewer {
  person: string | null;
  fullAccess(): boolean;
}

async function connectors(deps: PageRpcDeps, call: PageCall): Promise<PageRpcAnswer> {
  const declared = deps.apps.declaredConnectors(call.threadId, call.messageId);
  if (!declared.length) return refuse(409, pageUseRefusal("connectors", false));
  if (!deps.connectors || !call.viewer) return refuse(503, "This page cannot reach connected apps on this computer.");
  const caller = {
    botId: call.botId, person: call.viewer.person, declared, fullAccess: call.viewer.fullAccess, engaged: call.params.engaged === true,
    audit: { label: `page ${call.messageId}`, key: `${call.threadId}:${call.messageId}`, threadId: call.threadId },
  };
  if (call.method === "mausbot/connectors/list") return answer({ connectors: await deps.connectors.list(caller) });
  const target = pageConnectorTarget(call.params, declared);
  if (!target) return refuse(400, "mausbot.connectors.call needs (connector or server, tool name, arguments object).", RPC_INVALID_PARAMS);
  const result = await deps.connectors.call(caller, target, call.params.arguments);
  if (!result.ok) return refuse(result.status, result.message, result.status === 400 ? RPC_INVALID_PARAMS : RPC_HOST_REFUSED);
  return answer({ result: result.result, ...(result.truncated ? { truncated: true } : {}) });
}

type PageCall = { botId: string; threadId: string; messageId: string; method: PageRpcMethod; params: Record<string, unknown>; viewer?: PageViewer };

export async function pageRpc(deps: PageRpcDeps, call: PageCall): Promise<PageRpcAnswer> {
  const use = pageMethodUse(call.method);
  if (use === "connectors") return connectors(deps, call);
  if (!deps.apps.declaredUses(call.threadId, call.messageId).includes(use)) return refuse(409, pageUseRefusal(use, false));
  // This build has no Data engine, so a page's data queries have nothing to read.
  if (call.method === "mausbot/data/query") return refuse(503, "This page cannot read data on this computer.");
  const { states } = deps.apps;
  const key = call.params.key;
  const keyed = typeof key === "string" && key.length > 0 && key.length <= APP_LIMITS.pageStateKeyChars;
  if (call.method !== "mausbot/state/keys" && !keyed) {
    return refuse(400, `A state key is text of 1 to ${APP_LIMITS.pageStateKeyChars} characters.`, RPC_INVALID_PARAMS);
  }
  if (call.method === "mausbot/state/keys") {
    const keys = states.keys(call.threadId, call.messageId);
    return keys.ok ? answer({ keys: keys.value }) : refuse(keys.status, keys.error);
  }
  if (call.method === "mausbot/state/get") {
    const got = states.get(call.threadId, call.messageId, key as string);
    return got.ok ? answer(got.value === undefined ? {} : { value: got.value }) : refuse(got.status, got.error);
  }
  if (deps.apps.paused()) return refuse(503, PAUSED);
  const set = states.set(call.threadId, call.messageId, key as string, call.params.value);
  return set.ok ? answer({}) : refuse(set.status, set.error, set.status === 400 ? RPC_INVALID_PARAMS : RPC_HOST_REFUSED);
}
