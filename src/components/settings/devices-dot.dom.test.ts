// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setLocale } from "@/lib/i18n";
import { initialState, StoreContext } from "@/state/store";
import { devicesDot, setDevicesSignal } from "./devices-signal";
import { fullContext, visiblePages } from "./settings-index";
import { SettingsNav } from "./SettingsNav";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const place = { name: "This computer", kind: "computer" as const, color: null, named: false };
let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  setLocale("en");
  setDevicesSignal(null);
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ error: "no route" }, { status: 404 })));
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  const ctx = fullContext({ advanced: false });
  act(() => root.render(createElement(StoreContext.Provider, { value: { state: initialState, dispatch: vi.fn() } as never },
    createElement(SettingsNav, { ctx, place, pages: visiblePages(ctx), current: "overview", query: "", hits: [], keyHits: [], narrow: false,
      onQuery: vi.fn(), onOpen: vi.fn(), onHit: vi.fn(), onKey: vi.fn(), onClose: vi.fn() }))));
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  setDevicesSignal(null);
  vi.unstubAllGlobals();
});

describe("the nav without Devices", () => {
  it("draws no Devices entry and no mark, whatever the devices signal says", () => {
    act(() => setDevicesSignal({ place: "computer:This computer", needsYou: true, phoneConnected: true }));
    expect(host.querySelector("[data-settings-page=devices]")).toBeNull();
    expect(host.querySelector("[data-settings-dot]")).toBeNull();
  });
});

describe("devicesDot", () => {
  it("puts what needs the person before a connected phone", () => {
    expect(devicesDot({ place: "x", needsYou: true, phoneConnected: false })).toBe("warning");
    expect(devicesDot({ place: "x", needsYou: false, phoneConnected: true })).toBe("success");
    expect(devicesDot({ place: "x", needsYou: false, phoneConnected: false })).toBeNull();
  });
});
