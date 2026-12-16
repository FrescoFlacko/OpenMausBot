import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppSettingsSection } from "@/state/store";
import { SettingsModal } from "./SettingsModal";
import { preloadSettingsPage } from "./settings/pages/SettingsPageBody";

beforeAll(() => preloadSettingsPage("overview"));

// These pin the card as always offered; the server decides who may act.
const fixture = vi.hoisted(() => ({ section: "companion" as AppSettingsSection, config: undefined as { cloudHome?: boolean } | undefined, phonePairing: 0 }));
vi.mock("@/lib/interface-mode", () => ({ useAdvancedMode: () => true, setAdvancedMode: () => {} }));
vi.mock("./DesktopCapabilities", () => ({ useDesktopCapabilities: () => ({ capabilities: {} }) }));
vi.mock("@/lib/use-owner-or-admin", () => ({ useOwnerOrAdmin: () => true }));

vi.mock("@/state/store", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/state/store")>(),
  api: vi.fn(),
  useStore: () => ({ state: { appSettingsSection: fixture.section, config: fixture.config, appSettingsPhonePairing: fixture.phonePairing, instances: [], bots: [] }, dispatch: vi.fn() }),
}));
vi.mock("./RemoteComputerSection", () => ({ RemoteComputerSection: () => null }));
vi.mock("./CustomDomainSettings", () => ({ CustomDomainSettings: () => null }));
vi.mock("./settings/pages/DevicesPage", () => ({ DevicesPage: () => "DEVICES_PAGE" }));
vi.mock("./ServerPairingCard", () => ({ ServerPairingCard: () => "SERVER_PAIRING_CARD_MARKER" }));

beforeEach(() => {
  vi.clearAllMocks();
  fixture.section = "companion";
  fixture.config = undefined;
  fixture.phonePairing = 0;
  vi.stubGlobal("document", { documentElement: { dataset: {} } });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const render = () => renderToStaticMarkup(createElement(SettingsModal));

describe("the old phone section, opened by Connect your phone or a link", () => {
  it.each([
    ["a hosted server reached from a browser", {}, undefined],
    ["the desktop app on this computer", { ogb: { companion: {} } }, undefined],
    ["the desktop app on a server it owns", { ogb: {} }, undefined],
    ["a desktop that drives another computer", { ogb: { remoteClient: { active: true } } }, undefined],
    ["an OMB Cloud home", {}, { cloudHome: true }],
  ] as const)("opens no Devices page or pairing card on %s", (_where, window, config) => {
    vi.stubGlobal("window", window);
    fixture.config = config;
    fixture.phonePairing = 3;
    const html = render();
    expect(html).not.toContain("DEVICES_PAGE");
    expect(html).not.toContain('data-settings-page="devices"');
    expect(html).not.toContain('data-settings-page-open="devices"');
    expect(html).not.toContain("SERVER_PAIRING_CARD_MARKER");
    expect(html).not.toContain('data-settings-page="people"');
  });
});
