import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { ProviderInstance } from "../contracts.ts";
import { json, readBody } from "../harness/http.ts";
import type { RequestAuth } from "../request-auth.ts";
import type { BotRecord } from "../store.ts";
import { createBotCopilotRoutes, type BotCopilotRouteDeps } from "./bot-copilot.ts";
import { dispatchRoutes } from "./table.ts";

const servers: Server[] = [];

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((done) => server.close(() => done()))));
});

const BOT = { id: "coder", name: "Coder", cwd: "", modelSelection: { instanceId: "githubCopilot", model: "auto" } } as unknown as BotRecord;

function copilot(processes: Record<string, { running: boolean; pid: number | null }> = {}) {
  return {
    driverKind: "copilotAgent",
    forgetBot: vi.fn(async (_botId: string) => {}),
    botProcess: (botId: string) => processes[botId] ?? { running: false, pid: null },
  } as unknown as ProviderInstance & { forgetBot: ReturnType<typeof vi.fn> };
}

async function serve(overrides: Partial<BotCopilotRouteDeps> = {}) {
  const instances = [copilot({ coder: { running: true, pid: 4242 } }), copilot()];
  const deps: BotCopilotRouteDeps = {
    bot: (id) => (id === BOT.id ? BOT : undefined),
    levelOf: () => "edit",
    copilotInstances: () => instances,
    runsOnCopilot: () => true,
    copilotHome: (bot) => `/data/engine-homes/copilot/local/${bot.id}`,
    workspace: (bot) => `/data/workspaces/${bot.id}`,
    busy: () => false,
    resetSessions: vi.fn(),
    ...overrides,
  };
  const routes = [createBotCopilotRoutes(deps)];
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const auth = { kind: "loopback", scopes: ["admin"] } as RequestAuth;
    const handled = await dispatchRoutes(routes, { req, res, url, path: url.pathname, method: req.method ?? "GET", auth, json, readBody });
    if (!handled) json(res, 404, { error: "no such route" });
  });
  servers.push(server);
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  return { base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, deps, instances };
}

const post = (url: string, body?: unknown) => fetch(url, {
  method: "POST", headers: { "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});

describe("a bot's Copilot CLI routes", () => {
  it("report the bot's Copilot home, workspace and live process", async () => {
    const { base } = await serve();
    const response = await fetch(`${base}/api/bots/coder/copilot-status`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      copilotHome: "/data/engine-homes/copilot/local/coder", running: true, pid: 4242, workspace: "/data/workspaces/coder",
    });
  });

  it("report no process for a bot that has not run", async () => {
    const { base } = await serve({ copilotInstances: () => [copilot()] });
    expect(await (await fetch(`${base}/api/bots/coder/copilot-status`)).json()).toMatchObject({ running: false, pid: null });
  });

  it("restart stops only this bot's process on every Copilot instance and keeps its sessions", async () => {
    const { base, deps, instances } = await serve();
    const response = await post(`${base}/api/bots/coder/restart-copilot`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, botId: "coder", copilotHome: "/data/engine-homes/copilot/local/coder", sessionReset: false });
    for (const instance of instances) expect(instance.forgetBot).toHaveBeenCalledExactlyOnceWith("coder");
    expect(deps.resetSessions).not.toHaveBeenCalled();
  });

  it.each([
    ["the body", "", { resetSession: true }],
    ["the query", "?resetSession=true", undefined],
  ])("reset, asked in %s, also drops the bot's saved sessions after stopping it", async (_where, query, body) => {
    const order: string[] = [];
    const instance = copilot();
    instance.forgetBot.mockImplementation(async () => { order.push("stop"); });
    const { base, deps } = await serve({ copilotInstances: () => [instance], resetSessions: vi.fn(() => { order.push("reset"); }) });
    const response = await post(`${base}/api/bots/coder/restart-copilot${query}`, body);
    expect(await response.json()).toMatchObject({ ok: true, sessionReset: true });
    expect(deps.resetSessions).toHaveBeenCalledExactlyOnceWith("coder");
    expect(order).toEqual(["stop", "reset"]);
  });

  it("refuses to restart a bot in the middle of a turn", async () => {
    const { base, instances } = await serve({ busy: () => true });
    const response = await post(`${base}/api/bots/coder/restart-copilot`, { resetSession: true });
    expect(response.status).toBe(409);
    expect(((await response.json()) as { error: string }).error).toMatch(/Coder is working/);
    expect(instances[0]!.forgetBot).not.toHaveBeenCalled();
  });

  it("lets only an editor restart, and hides the bot from someone who cannot see it", async () => {
    const viewer = await serve({ levelOf: () => "view" });
    expect((await post(`${viewer.base}/api/bots/coder/restart-copilot`)).status).toBe(403);
    expect((await fetch(`${viewer.base}/api/bots/coder/copilot-status`)).status).toBe(200);
    expect(viewer.instances[0]!.forgetBot).not.toHaveBeenCalled();
    const stranger = await serve({ levelOf: () => "none" });
    expect((await fetch(`${stranger.base}/api/bots/coder/copilot-status`)).status).toBe(404);
  });

  it("answers 404 for an unknown bot and 409 for a bot on another engine", async () => {
    const { base } = await serve();
    expect((await post(`${base}/api/bots/ghost/restart-copilot`)).status).toBe(404);
    const other = await serve({ runsOnCopilot: () => false });
    const response = await fetch(`${other.base}/api/bots/coder/copilot-status`);
    expect(response.status).toBe(409);
    expect(((await response.json()) as { error: string }).error).toBe("This bot does not run on GitHub Copilot.");
  });

  it("leaves other methods and paths to later routes", async () => {
    const { base } = await serve();
    expect((await fetch(`${base}/api/bots/coder/restart-copilot`)).status).toBe(404);
    expect(((await (await fetch(`${base}/api/bots/coder/restart-copilot`)).json()) as { error: string }).error).toBe("no such route");
  });
});
