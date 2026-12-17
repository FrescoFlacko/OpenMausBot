// @vitest-environment happy-dom
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fixture = vi.hoisted(() => ({
  status: { copilotHome: "/data/engine-homes/copilot/local/b1", running: true, pid: 4242, workspace: "/data/workspaces/b1" } as Record<string, unknown>,
  refusal: null as { status: number; message: string } | null,
  restartRefusal: null as string | null,
  sent: [] as Array<{ path: string; body: unknown }>,
  copied: [] as string[],
}));
vi.mock("@/lib/copy-text", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/copy-text")>();
  return { ...original, useCopyFeedback: (text: string) => ({ state: "idle", copy: () => fixture.copied.push(text) }) };
});
vi.mock("@/state/store", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/state/store")>();
  return {
    ...original,
    api: async (path: string, init?: { method?: string; body?: string }) => {
      if (init?.method === "POST") {
        const body = JSON.parse(init.body ?? "{}") as { resetSession: boolean };
        fixture.sent.push({ path, body });
        if (fixture.restartRefusal) throw new original.ApiError(fixture.restartRefusal, 409);
        return { ok: true, botId: "b1", copilotHome: fixture.status.copilotHome, sessionReset: body.resetSession };
      }
      if (fixture.refusal) throw new original.ApiError(fixture.refusal.message, fixture.refusal.status);
      return fixture.status;
    },
  };
});

const { CopilotInstanceCard, copilotProcessLine } = await import("./CopilotInstanceCard");

let host: HTMLDivElement;
let root: Root;
const settle = async () => { for (let i = 0; i < 4; i++) await new Promise((resolve) => setTimeout(resolve, 0)); };
const mount = async (bot: { id: string; name: string; busy: boolean } = { id: "b1", name: "Scout", busy: false }) => {
  flushSync(() => root.render(createElement(CopilotInstanceCard, { bot })));
  await settle();
};
const button = (attr: string) => host.querySelector<HTMLButtonElement>(`[${attr}]`)!;

beforeEach(() => {
  fixture.refusal = null;
  fixture.restartRefusal = null;
  fixture.sent = [];
  fixture.copied = [];
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  flushSync(() => root.unmount());
  host.remove();
});

describe("the Copilot CLI instance card", () => {
  it("shows the bot's Copilot home and workspace, copyable, with its process", async () => {
    await mount();
    expect(host.textContent).toContain("Copilot CLI instance");
    expect(host.textContent).toContain("Running · PID 4242");
    expect(host.querySelector("[data-copilot-path=COPILOT_HOME]")?.textContent).toBe("/data/engine-homes/copilot/local/b1");
    expect(host.querySelector("[data-copilot-path=Workspace]")?.textContent).toBe("/data/workspaces/b1");
    host.querySelector<HTMLButtonElement>('[aria-label="Copy COPILOT_HOME"]')!.click();
    expect(fixture.copied).toEqual(["/data/engine-homes/copilot/local/b1"]);
  });

  it("restarts, then resets the session, saying what the next turn does", async () => {
    await mount();
    button("data-copilot-restart").click();
    await settle();
    expect(fixture.sent).toEqual([{ path: "/api/bots/b1/restart-copilot", body: { resetSession: false } }]);
    expect(host.querySelector("[role=status]")?.textContent).toMatch(/^Restarted\./);
    button("data-copilot-reset").click();
    await settle();
    expect(fixture.sent.at(-1)).toEqual({ path: "/api/bots/b1/restart-copilot", body: { resetSession: true } });
    expect(host.querySelector("[role=status]")?.textContent).toMatch(/^Session reset\./);
  });

  it("shows the server's refusal", async () => {
    fixture.restartRefusal = "Scout is working. Stop its turn first, then restart Copilot.";
    await mount();
    button("data-copilot-restart").click();
    await settle();
    expect(host.querySelector("[role=status]")?.textContent).toBe(fixture.restartRefusal);
  });

  it("holds both buttons while the bot works", async () => {
    await mount({ id: "b1", name: "Scout", busy: true });
    expect(button("data-copilot-restart").disabled).toBe(true);
    expect(button("data-copilot-reset").disabled).toBe(true);
    expect(host.textContent).toContain("Scout is working.");
  });

  it("is absent for a bot that does not run on Copilot", async () => {
    fixture.refusal = { status: 409, message: "This bot does not run on GitHub Copilot." };
    await mount();
    expect(host.innerHTML).toBe("");
  });

  it("says when no process runs yet", () => {
    expect(copilotProcessLine({ running: false, pid: null })).toBe("Not running. It starts with the bot's next turn.");
  });
});
