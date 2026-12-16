import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Bot, InstanceInfo } from "@/state/store";
import { EnginesSettings } from "./EnginesSettings";

const fixture = vi.hoisted(() => ({ instances: [] as InstanceInfo[], bots: [] as Bot[], config: undefined as Record<string, unknown> | undefined }));
vi.mock("@/state/store", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/state/store")>(),
  useStore: () => ({ state: fixture, refreshInstances: async () => {}, refreshModels: async () => {} }),
}));
afterEach(() => vi.unstubAllGlobals());

describe("Settings → Engines → setup cards", () => {
  it("shows every Company provider as read-only while preserving personal controls", () => {
    vi.stubGlobal("window", {});
    fixture.bots = [];
    fixture.instances = ["claudeAgent", "codex", "openai-compat"].map((driverKind) => ({
      instanceId: `company.fixture.${driverKind}`, displayName: `Company ${driverKind}`, driverKind, readOnly: true,
      snapshot: { state: "available", authenticated: true }, models: { default: "model", options: [] },
      authentication: { method: "device-code", signOut: true }, install: { signInCommand: "fixture login" },
    }));
    const companyOnly = renderToStaticMarkup(createElement(EnginesSettings));
    for (const driver of ["claudeAgent", "codex", "openai-compat"]) expect(companyOnly).toContain(`Company ${driver}`);
    expect(companyOnly).toContain("managed by your organization");
    for (const control of ["Set CLI", "CLI path and updates", "Sign out of ChatGPT", "Update Claude", "fixture login", "Add another Claude account", "Add another ChatGPT account"]) expect(companyOnly).not.toContain(control);
    fixture.instances.push({ instanceId: "personal", displayName: "Personal Claude", driverKind: "claudeAgent", cliDefault: "claude",
      snapshot: { state: "available" }, models: { default: "sonnet", options: [] } });
    const withPersonal = renderToStaticMarkup(createElement(EnginesSettings));
    expect(withPersonal).toContain("Set CLI"); expect(withPersonal).toContain("CLI path and updates");
  });

  it("preserves one-click server installs and updates inside engine cards", () => {
    vi.stubGlobal("window", {});
    vi.stubGlobal("navigator", { userAgent: "Linux" });
    fixture.bots = [];
    fixture.instances = [{
      instanceId: "kimi", displayName: "Kimi", driverKind: "kimiAgent", cliDefault: "kimi",
      snapshot: { state: "unavailable" }, models: { default: "model", options: [] },
      install: { server: { package: "kimi-fixture" }, command: { linux: "npm install -g kimi-fixture" } },
    }];
    expect(renderToStaticMarkup(createElement(EnginesSettings))).toContain("Install Kimi here");
    fixture.instances[0].snapshot = {
      state: "available", authenticated: true,
      update: { title: "Kimi update available", message: "A newer version is available.", command: "npm install -g kimi-fixture@latest" },
    };
    const html = renderToStaticMarkup(createElement(EnginesSettings));
    expect(html).toContain("Update Kimi here");
    expect(html).not.toContain("Install Kimi here");
  });

  it("shows a standing warning from the snapshot without a command to run", () => {
    vi.stubGlobal("window", {});
    vi.stubGlobal("navigator", { userAgent: "Linux" });
    fixture.bots = [];
    fixture.instances = [{
      instanceId: "claude", displayName: "Claude", driverKind: "claudeAgent", cliDefault: "claude",
      snapshot: {
        state: "available", authenticated: true,
        warning: { title: "Bots inherit this machine's Claude Code setup", message: "OMB_CLAUDE_INHERIT_USER_CONFIG=1 is set." },
      },
      models: { default: "model", options: [] },
    }];
    const html = renderToStaticMarkup(createElement(EnginesSettings));
    expect(html).toContain("data-engine-warning-notice");
    expect(html).toContain("Bots inherit this machine&#x27;s Claude Code setup");
    expect(html).toContain("OMB_CLAUDE_INHERIT_USER_CONFIG=1 is set.");
    expect(html).not.toContain("data-engine-update-notice");
    delete fixture.instances[0].snapshot.warning;
    expect(renderToStaticMarkup(createElement(EnginesSettings))).not.toContain("data-engine-warning-notice");
  });

});

describe("Settings → AI in Simple mode", () => {
  const engine = (instanceId: string, driverKind: string, authenticated: boolean, extra: Partial<InstanceInfo> = {}): InstanceInfo => ({
    instanceId, driverKind, displayName: instanceId, cliDefault: instanceId,
    snapshot: { state: "available", authenticated }, models: { default: "model", options: [] }, ...extra,
  });
  const simple = (open = false) => {
    vi.stubGlobal("window", {});
    vi.stubGlobal("navigator", { userAgent: "Linux" });
    fixture.bots = [];
    return renderToStaticMarkup(createElement(EnginesSettings, { simple: true, more: { id: "ai-more", open, onToggle: () => {} } }));
  };
  const rows = (html: string) => [...html.matchAll(/data-simple-engine="([^"]+)"/g)].map((match) => match[1]);

  it("lists each ready provider, and each one signed in by subscription, as a row with Manage or Set up", () => {
    fixture.instances = [
      engine("claude", "claudeAgent", true),
      engine("codex", "codexAgent", false, { authentication: { method: "device-code" } }),
      engine("kimi", "kimiAgent", false),
    ];
    const html = simple();
    expect(html).toContain(">Providers</h3>");
    expect(rows(html)).toEqual(["claude", "codex"]);
    expect(html).toMatch(/data-simple-engine="claude"[\s\S]*?>Manage<\/button>/);
    expect(html).toMatch(/data-simple-engine="codex"[\s\S]*?>Sign in<\/button>/);
    expect(html).not.toContain("Model providers and accounts");
  });

  it("folds every other provider under More providers, in the same card, with the count", () => {
    fixture.instances = [engine("claude", "claudeAgent", true), engine("kimi", "kimiAgent", false), engine("mistral", "mistral", false)];
    expect(simple()).toMatch(/aria-expanded="false"[^>]*>[\s\S]*?More providers[\s\S]*?>2</);
    expect(simple()).not.toContain('data-simple-engine="kimi"');
    expect(simple(true)).toContain('data-simple-engine="kimi"');
  });
});
