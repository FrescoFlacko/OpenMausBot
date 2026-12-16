// @vitest-environment happy-dom
// Take control where the person watches: the real panel, its real control requests, a stand-in for the live desktop.
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Action, AppState, Bot, InstanceInfo } from "@/state/store";
import { viewerClosedRelease } from "./computer-takeover";

const fixture = vi.hoisted(() => ({
  advanced: false,
  held: false,
  /** Whether a take with a lease gets it: false plays a hold someone else already has. */
  owned: true,
  /** True plays a take the server turns down. */
  refuse: false,
  controls: [] as Array<{ action?: string; controlLeaseId?: string }>,
  controlPaths: [] as string[],
  posts: [] as string[],
}));
vi.mock("./DesktopCapabilities", async (importOriginal) => ({
  ...await importOriginal<typeof import("./DesktopCapabilities")>(),
  useCaptionChrome: () => ({ padClass: undefined }),
  useDesktopCapabilities: () => ({
    ready: true,
    capabilities: {
      host: { platform: "darwin", label: "Host", session: "unknown", packaged: true, homeDir: "/Users/me" },
      windowChrome: "native",
      screenPreview: { available: false, interaction: "none" },
      dictation: { available: false, engine: "none", onDevice: false },
      localComputer: { available: false, support: "unsupported", enabled: false, status: "unavailable" },
    },
  }),
}));
vi.mock("@/lib/interface-mode", () => ({ useAdvancedMode: () => fixture.advanced, setAdvancedMode: () => {} }));
vi.mock("./CloudScreenPreview", () => ({
  CloudScreenPreview: ({ onOpen }: { onOpen: () => void }) => createElement("button", { "data-preview": "", onClick: onOpen }, "preview"),
}));
vi.mock("./AndroidDevicePanel", () => ({ AndroidDevicePanel: () => null, useAndroidUsbDevices: () => ({ devices: [] }) }));
vi.mock("./CloudBackendPicker", () => ({ CloudBackendPicker: () => null }));
vi.mock("./bot-settings/RoutinesSection", () => ({ RoutinesSection: () => null }));
vi.mock("@/state/store", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/state/store")>(),
  api: async (path: string, init?: RequestInit) => {
    const route = path.split("?")[0]!;
    if (init?.method === "POST") fixture.posts.push(route);
    if (route === "/api/bots/scout/computer/control") {
      fixture.controlPaths.push(path);
      if (init?.method !== "POST") return { held: fixture.held, helpReason: null };
      const body = JSON.parse(String(init.body));
      fixture.controls.push(body);
      if (body.action === "take") {
        if (fixture.refuse) return { held: false, helpReason: null };
        const owned = !fixture.held || fixture.owned;
        fixture.held = true;
        return { held: true, helpReason: null, ...(body.controlLeaseId ? { owned: owned && fixture.owned, acquired: owned } : {}) };
      }
      fixture.held = false;
      return { held: false, helpReason: null };
    }
    if (route === "/api/bots/scout/local-computer") {
      return {
        mode: "per-bot", max_instances: 2, image: true, create_supported: true, container: "running", imageMatches: true,
        managed: true, network: "loopback", security: "hardened", persistence: "durable", desktopReady: true, ready: true,
        problem: null, viewer_url: "http://127.0.0.1:49152/vnc.html#password=fixture", target_key: `bot:${"a".repeat(64)}`,
      };
    }
    if (route === "/api/bots/scout/local-computer/screenshot") return { image: "data:image/png;base64,FRAME" };
    if (route === "/api/bots/scout/computer") {
      return { configured: true, ready: true, managed: true, imageMatches: true, container: "running", problem: null, box: { state: "ready" } };
    }
    if (route === "/api/bots/scout/computer/screenshot") return { png: "FRAME", format: "png" };
    if (route === "/api/bots/scout/computer/join") return { joinUrl: "https://desktop.invalid/scout" };
    return {};
  },
}));

const { ComputerPanel } = await import("./ComputerPanel");
const { BotEditorStore, initialState } = await import("@/state/store");

const engine = {
  instanceId: "claude", driverKind: "claudeAgent", displayName: "Claude", access: "subscription",
  snapshot: { state: "available", version: "1", authenticated: true },
  models: { default: "m", options: [{ id: "m", label: "M" }] },
  capabilities: { computerMcp: true, browserMcp: true },
} as InstanceInfo;
const makeBot = (patch: Partial<Bot> = {}): Bot => ({
  id: "scout", threadId: "thread", name: "Scout", title: "", description: "", color: "green",
  notifications: true, unread: false, busy: true, messages: [],
  modelSelection: { instanceId: "claude", model: "m" },
  tasks: [{ threadId: "thread", title: "Thread", createdAt: 1, approvalMode: "ask" }],
  ...patch,
}) as unknown as Bot;

let root: Root | null = null;
let state: AppState;
let shown: Bot;
const draw = () => flushSync(() => root!.render(createElement(BotEditorStore, {
  value: {
    state,
    dispatch: (action: Action) => {
      if (action.type !== "computerControl") return;
      state = { ...state, computerControl: { ...state.computerControl, [action.botId]: { held: action.held, helpReason: action.helpReason, help: action.help } } };
      queueMicrotask(draw);
    },
    flushBotPatches: async () => null,
    refreshInstances: async () => {},
    refreshModels: async () => {},
  },
  children: createElement(ComputerPanel, { bot: shown }),
})));
const settle = async () => {
  for (let i = 0; i < 25; i++) await new Promise((resolve) => setTimeout(resolve, 0));
};
const open = async (bot: Bot) => {
  shown = bot;
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  draw();
  await settle();
};
const button = (label: string) => [...document.querySelectorAll("button")].find((candidate) => candidate.textContent?.trim() === label);
const press = async (label: string) => {
  const target = button(label);
  expect(target, `no "${label}" button in: ${document.body.textContent}`).toBeDefined();
  flushSync(() => target!.click());
  await settle();
};
const liveDesktop = () => document.querySelector<HTMLElement>("[data-live-desktop]");
/** What the server's broadcast does to every open view. */
const heldElsewhere = (held: boolean) => {
  state = { ...state, computerControl: { ...state.computerControl, scout: { held, helpReason: null } } };
  if (root) draw();
};

beforeEach(() => {
  // The panel remembers each conversation's tab (computer-panel-view.ts), so one test's tab must not open the next test on it.
  const saved = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => saved.get(key) ?? null,
    setItem: (key: string, value: string) => void saved.set(key, value),
    removeItem: (key: string) => void saved.delete(key),
  });
  fixture.advanced = false;
  fixture.held = false;
  fixture.owned = true;
  fixture.refuse = false;
  fixture.controls = [];
  fixture.controlPaths = [];
  fixture.posts = [];
  state = { ...initialState, instances: [engine], config: { box: { configured: true } } as AppState["config"], computerControl: {} } as AppState;
  vi.stubGlobal("ogb", {
    desktopViewer: { open: vi.fn(async () => true), close: vi.fn(async () => true), onState: () => () => {}, currentState: async () => ({ open: false, contextId: null }) },
  });
  vi.spyOn(window, "open").mockImplementation(() => null);
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? "{}"));
    if (url === "/api/bots/scout/computer/control" && body.action === "release") {
      fixture.held = false;
      setTimeout(() => heldElsewhere(false), 0);
    }
    return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
  }));
});
afterEach(() => {
  root?.unmount();
  root = null;
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function pressEscape() {
  (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
}

describe("taking control of a Local VM", () => {
  it.each([
    ["Local VM", { computer: "vm" }],
    ["VPS", { computer: "cloud", cloudBackend: "vps" }],
    ["provider-hosted cloud", { computer: "cloud" }],
  ] as const)("Advanced watches %s full screen without taking control", async (_label, config) => {
    fixture.advanced = true;
    await open(makeBot(config));
    await press("Full screen");
    const watch = () => document.querySelector<HTMLElement>("[data-watch-full-screen]");
    expect(watch()).not.toBeNull();
    expect(fixture.controls).toEqual([]);
    pressEscape();
    await settle();
    expect(watch()).toBeNull();
    expect(fixture.controls).toEqual([]);
    await press("Full screen");
    const take = [...watch()!.querySelectorAll("button")].find((candidate) => candidate.textContent?.trim() === "Take control")!;
    flushSync(() => take.click());
    await settle();
    expect(fixture.controls.map((control) => control.action)).toEqual(["take"]);
  });

  it.each(["before opening", "while watching"] as const)("Advanced can watch a Local VM full screen when sign-in is requested %s", async (timing) => {
    fixture.advanced = true;
    await open(makeBot({ computer: "vm" }));
    const watch = () => document.querySelector<HTMLElement>("[data-watch-full-screen]");
    const trigger = button("Full screen")!;
    trigger.focus();
    if (timing === "while watching") {
      await press("Full screen");
      expect(watch()).not.toBeNull();
    }

    state = {
      ...state,
      computerControl: {
        ...state.computerControl,
        scout: {
          held: false,
          helpReason: "Sign in to the fixture",
          help: { botId: "scout", threadId: "thread", messageId: "sign-in", site: "fixture.invalid", place: "vm" },
        },
      },
    };
    draw();
    await settle();
    expect(document.querySelector('[data-testid="sign-in-banner"]')?.textContent).toContain("fixture.invalid");
    expect(fixture.controls).toEqual([]);
    if (timing === "before opening") await press("Full screen");
    expect(watch()).not.toBeNull();
    expect(fixture.controls).toEqual([]);

    pressEscape();
    await settle();
    expect(watch()).toBeNull();
    expect(document.activeElement).toBe(trigger);
    expect(fixture.controls).toEqual([]);
    const takeButtons = [...document.querySelectorAll("button")].filter((candidate) => candidate.textContent?.trim() === "Take control");
    expect(takeButtons).toHaveLength(1);
    expect(takeButtons[0]!.closest('[data-testid="sign-in-banner"]')).not.toBeNull();
  });

  it("hands back the hold it took with its own lease, at once, and returns to watching", async () => {
    await open(makeBot({ computer: "vm" }));
    await press("Take control");
    await press("Hand control back");
    expect(fixture.controls.at(-1)).toEqual({ action: "release", controlLeaseId: fixture.controls[0]!.controlLeaseId, target: `local/bot-${"a".repeat(64)}` });
    expect(liveDesktop()).toBeNull();
    expect(button("Take control")).toBeDefined();
  });

  it("full screen shows only errors from a Take control tried there, and leaves Escape to a dialog opened over it", async () => {
    fixture.refuse = true;
    await open(makeBot({ computer: "vm" }));
    await press("Take control");
    expect(fixture.controls.map((control) => control.action)).toEqual(["take"]);
    await press("Full screen");
    const watch = () => document.querySelector<HTMLElement>("[data-watch-full-screen]");
    expect(watch()!.querySelector("[role=alert]"), "an earlier panel error is not news in full screen").toBeNull();

    const over = document.createElement("button");
    const overKeys = vi.fn();
    over.addEventListener("keydown", overKeys);
    document.body.append(over);
    over.focus();
    const escape = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    over.dispatchEvent(escape);
    await settle();
    expect(overKeys, "the dialog over full screen gets its Escape").toHaveBeenCalledOnce();
    expect(escape.defaultPrevented).toBe(false);
    expect(watch(), "Escape in a dialog over full screen belongs to that dialog").not.toBeNull();
    over.remove();
  });

  it("a refused Take control in full screen keeps watching and says why", async () => {
    fixture.refuse = true;
    await open(makeBot({ computer: "vm" }));
    await press("Full screen");
    const watch = () => document.querySelector<HTMLElement>("[data-watch-full-screen]");
    const take = [...watch()!.querySelectorAll("button")].find((candidate) => candidate.textContent?.trim() === "Take control")!;
    take.focus();
    flushSync(() => take.click());
    expect(take.disabled, "Take control waits while the request is out").toBe(true);
    expect(document.activeElement, "focus stays in full screen, not on a button that went disabled").toBe(watch());
    await settle();
    expect(fixture.controls.map((control) => control.action)).toEqual(["take"]);
    expect(watch(), "a failed take must not drop the person out of full screen").not.toBeNull();
    expect(watch()!.querySelector("[role=alert]")?.textContent).toBeTruthy();
    pressEscape();
    await settle();
    expect(watch(), "Escape still leaves full screen after a refused take").toBeNull();
  });

  it("full screen keeps Tab inside and gives focus back to Full screen when it closes", async () => {
    await open(makeBot({ computer: "vm" }));
    const trigger = button("Full screen")!;
    trigger.focus();
    await press("Full screen");
    const watch = document.querySelector<HTMLElement>("[data-watch-full-screen]")!;
    const [exit, take] = [...watch.querySelectorAll("button")];
    expect(document.activeElement).toBe(exit);
    exit!.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", shiftKey: true, bubbles: true, cancelable: true }));
    expect(document.activeElement, "Shift+Tab from Exit must stay in full screen").toBe(take);
    pressEscape();
    await settle();
    expect(document.querySelector("[data-watch-full-screen]")).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it("asks about and takes the conversation's own computer", async () => {
    await open(makeBot({ computer: "vm" }));
    await press("Take control");
    await press("Hand control back");
    expect(fixture.controlPaths).toHaveLength(3);
    expect(new Set(fixture.controlPaths)).toEqual(new Set(["/api/bots/scout/computer/control?threadId=thread"]));
  });

  it("says another viewer has paused the bots while a hold this panel did not take lasts, and still offers the hand-back", async () => {
    fixture.held = true;
    fixture.owned = false;
    heldElsewhere(true);
    await open(makeBot({ computer: "vm" }));
    expect(document.body.textContent).toContain("Another viewer has paused bot control on this desktop");
    expect(document.body.textContent).not.toContain("You're in control");
    expect(button("Hand control back")).toBeDefined();
  });

});

describe("taking control of other computers", () => {
  it("a cloud computer's provider-hosted desktop still opens in the app's own viewer window", async () => {
    await open(makeBot({ computer: "cloud" }));
    await press("Take control");
    expect(liveDesktop()).toBeNull();
    expect(fixture.posts).toContain("/api/bots/scout/computer/join");
    expect(window.ogb!.desktopViewer!.open).toHaveBeenCalledWith("https://desktop.invalid/scout", "Scout's live desktop", "scout");
  });

  it("closing a cloud computer's viewer window gives back the hold its open took, by that lease", async () => {
    await open(makeBot({ computer: "cloud" }));
    await press("Take control");
    expect(viewerClosedRelease("scout")).toEqual({ action: "release", controlLeaseId: fixture.controls[0]!.controlLeaseId });
  });

  it("a cloud computer's desktop is taken before it opens even while the bot shows a hold another device has elsewhere", async () => {
    fixture.held = true;
    heldElsewhere(true);
    await open(makeBot({ computer: "cloud" }));
    await press("Full screen");
    expect(fixture.controls).toEqual([{ action: "take", controlLeaseId: expect.stringMatching(/^[0-9a-f]{36}$/) }]);
    expect(fixture.controlPaths.at(-1)).toContain("threadId=thread");
    expect(window.ogb!.desktopViewer!.open).toHaveBeenCalledWith("https://desktop.invalid/scout", "Scout's live desktop", "scout");
  });
});
