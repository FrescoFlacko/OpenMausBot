import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, describe, expect, it, vi } from "vitest";
import type { Bot, InstanceInfo, Message } from "@/state/store";

vi.hoisted(() => {
  vi.stubGlobal("window", {});
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {} });
});
vi.mock("@/state/store", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/state/store")>();
  return { ...original, useStore: () => ({
    state: { ...original.initialState, instances: [{ instanceId: "test", driverKind: "codex", displayName: "Test" } as InstanceInfo] },
    dispatch: vi.fn(),
    flushBotPatches: vi.fn(),
  }) };
});
vi.mock("./DesktopCapabilities", async (importOriginal) => ({
  ...await importOriginal<typeof import("./DesktopCapabilities")>(),
  useDesktopCapabilities: () => ({ capabilities: { dictation: { available: false }, host: { packaged: true, platform: "other" }, localComputer: { available: false, reasonCode: "cua-driver-unavailable", message: "" } }, ready: true }),
}));
vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));
vi.mock("./ModelPicker", () => ({ ModelPicker: () => createElement("span") }));
vi.mock("./ApprovalModeSelector", () => ({ ApprovalModeSelector: () => createElement("span") }));

const { ChatView } = await import("./ChatView");
afterAll(() => vi.unstubAllGlobals());

const message = (id: string, text: string, extra: Partial<Message> = {}): Message =>
  ({ id, role: "user", kind: "text", text, at: 1_700_000_000_000, ...extra }) as Message;

const bot = (messages: Message[]): Bot => ({
  id: "bot", threadId: "t1", name: "Pepper", title: "", description: "", color: "green",
  notifications: true, unread: false, busy: false, messages,
  modelSelection: { instanceId: "test", model: "m" },
});

const appRow = message("a1", "[App] Coffee counter\nCups of coffee today", {
  role: "bot", kind: "app",
  app: { v: 1, source: "html", title: "Coffee counter", doc: "d0", rev: 0, bytes: 900, height: 200, border: true, network: { connect: [], resources: [] } },
});

describe("stored app rows", () => {
  it("draw nothing where the app's page used to be", () => {
    const markup = renderToStaticMarkup(createElement(ChatView, { bot: bot([message("m1", "count my coffees"), appRow]) }));
    expect(markup).toContain("count my coffees");
    expect(markup).not.toContain("data-app=");
    expect(markup).not.toContain("Coffee counter");
  });

  it("draw nothing when the payload never arrived either", () => {
    const markup = renderToStaticMarkup(createElement(ChatView, { bot: bot([{ ...appRow, app: undefined }]) }));
    expect(markup).not.toContain("data-app=");
    expect(markup).not.toContain("Cups of coffee today");
  });
});
