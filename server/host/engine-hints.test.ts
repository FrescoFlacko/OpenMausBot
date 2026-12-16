import { describe, expect, it } from "vitest";

import type { EngineInstall, ProviderSnapshot } from "../contracts.ts";
import { BUILT_IN_DRIVERS } from "../drivers/builtIn.ts";
import { DEFAULT_FLEET } from "../instance-fleets.ts";
import { modelMenu, type MenuEngine } from "../routes/internal-models.ts";
import { botPersona } from "../system-prompt.ts";
import { createEngineHints, engineHint, type EngineHint, type EngineHintInput } from "./engine-hints.ts";

const PROVIDERS = "Settings → AI → Providers";
const KEYS = "Settings → AI → Other services (not in this build of the app: no page shows it)";
const notInstalled: ProviderSnapshot = { state: "unavailable", reason: "agy: command not found" };
const signedOut: ProviderSnapshot = { state: "available", authenticated: false };
const driver = (kind: string) => BUILT_IN_DRIVERS.find((one) => one.driverKind === kind)!;
const managed: EngineInstall = { managed: { label: "Antigravity", downloadBytes: 1 } };
const hint = (input: Partial<EngineHintInput>) => engineHint({
  name: "Engine", driverKind: "x", enabled: true, access: undefined, snapshot: undefined, install: undefined, signIn: undefined, ...input,
});

describe("engineHint", () => {
  it("says Google's engine signs in with a Google account, not an API key, whether it is set up yet or only signed out", () => {
    const antigravity = { name: "Google Gemini (Antigravity)", driverKind: "antigravityAgent", access: "subscription" as const,
      account: "Google", signIn: { method: "callback-url" } };
    const fresh = hint({ ...antigravity, snapshot: notInstalled, install: managed });
    expect(fresh).toEqual({ why: "not set up yet",
      connect: `sign in with your Google account in ${PROVIDERS}; a subscription on that account covers it, no API key (the app installs it first)` });
    expect(hint({ ...antigravity, snapshot: signedOut, install: managed })).toEqual({ why: "not signed in",
      connect: `sign in with your Google account in ${PROVIDERS}; a subscription on that account covers it, no API key` });
    // On a platform with no runtime to download it is installed first, then signed in the same way.
    expect(hint({ ...antigravity, snapshot: notInstalled }).connect).toBe(`install it in ${PROVIDERS}, then sign in there with that provider's account (no API key)`);
  });

  it("sends a key-only engine to the key, billed to it, and never claims a plan covers it", () => {
    const keyOnly = { name: "Mistral (API)", driverKind: "mistral", access: "api" as const };
    expect(hint({ ...keyOnly, snapshot: { state: "unavailable", reason: "No API key" } })).toEqual({ why: "no API key saved",
      connect: `save its API key in ${KEYS} (use is billed to that key)` });
    expect(hint({ ...keyOnly, snapshot: { state: "available", authenticated: false } }).why).toBe("no working API key saved");
    // A key engine with its own program is installed first, then given the key.
    expect(hint({ name: "Harness", driverKind: "harnessAgent", access: "api", install: driver("copilotAgent").install, snapshot: notInstalled }).connect)
      .toBe(`install it in ${PROVIDERS}, then save its API key in ${KEYS} (use is billed to that key)`);
    // A company's key is the company's: no key of the person's own is asked for.
    expect(hint({ ...keyOnly, managed: true, snapshot: { state: "available", authenticated: false } }).connect).not.toMatch(/API key/u);
  });

  it("names the account and the terminal step of an engine signed in outside the app", () => {
    expect(hint({ name: "Codex", driverKind: "codex", account: "ChatGPT", signIn: { method: "device-code" }, snapshot: signedOut }).connect)
      .toBe(`sign in with your ChatGPT account in ${PROVIDERS}; a subscription on that account covers it, no API key`);
    expect(hint({ name: "GitHub Copilot", driverKind: "copilotAgent", install: driver("copilotAgent").install, snapshot: signedOut }).connect)
      .toBe(`run \`copilot login\` in a terminal on the computer the bots run on, or follow ${PROVIDERS}`);
    // Nothing known about how it signs in: no claim either way.
    expect(hint({ name: "Engine", driverKind: "engineAgent", access: "subscription", install: { command: { darwin: "x", linux: "x", win32: "x" } }, snapshot: notInstalled }).connect)
      .toBe(`install it in ${PROVIDERS}; it then shows how it signs in`);
  });

  it("gives each other reason its own line", () => {
    const cases: Array<[Partial<EngineHintInput>, EngineHint]> = [
      [{ enabled: false, snapshot: signedOut }, { why: "turned off", connect: `turn it on in ${PROVIDERS}` }],
      [{ policy: "Acme does not allow the Engine engine on this computer. Choose another model for this bot." },
        { why: "not allowed by the organization", connect: "Acme does not allow the Engine engine on this computer. Choose another model for this bot." }],
      [{ offered: false }, { why: "not offered on this server", connect: "its admin chooses which AIs it offers" }],
      [{ snapshot: { ...notInstalled, installing: true } }, { why: "being installed now", connect: "nothing to do: it is ready in a few minutes" }],
      [{ snapshot: { state: "available", notEngineCli: true } }, { why: "its program path runs another program", connect: `reset the path in ${PROVIDERS}` }],
      [{ snapshot: { state: "unavailable", ollama: { state: "not-running", url: "http://127.0.0.1:11434" } } },
        { why: "its Ollama server is not answering", connect: `start Ollama and pull a model, or change its address in ${PROVIDERS}` }],
      [{ snapshot: { ...signedOut, authenticationUnavailableReason: "Sign-in needs the desktop app." } }, { why: "can't be signed in here", connect: "Sign-in needs the desktop app." }],
      [{ broken: true }, { why: "its saved settings can't be read", connect: `fix or remove it in ${PROVIDERS}` }],
      [{ snapshot: { state: "available", authenticated: true } }, { why: "can't run now", connect: `${PROVIDERS} shows why` }],
      [{ snapshot: { state: "unavailable", version: "1.0.0", reason: "The CLI exited." } }, { why: "can't run now", connect: `${PROVIDERS} shows why` }],
    ];
    for (const [input, expected] of cases) expect(hint(input)).toEqual(expected);
  });

  it("reads an installed engine's own refusal instead of calling it not installed (the drivers' real snapshots)", () => {
    const plan = "ChatGPT plan sign-in is not available on this Cloud. Choose a Company model, or use an API key.";
    expect(hint({ name: "ChatGPT plan", driverKind: "codex", account: "ChatGPT", signIn: { method: "browser-pkce" }, install: driver("copilotAgent").install,
      snapshot: { state: "unavailable", authenticated: false, chatgptPlan: true, reason: plan, authenticationUnavailableReason: plan } }))
      .toEqual({ why: "can't be signed in here", connect: plan });
    // GitHub Copilot installed, signed out (core.ts).
    expect(hint({ name: "GitHub Copilot", driverKind: "copilotAgent", access: "subscription", install: driver("copilotAgent").install,
      snapshot: { state: "unavailable", reason: "GitHub Copilot is not signed in.", authenticated: false, version: "1.0.106" } }))
      .toEqual({ why: "not signed in", connect: `run \`copilot login\` in a terminal on the computer the bots run on, or follow ${PROVIDERS}` });
    // Not installed (no version) is the install step.
    expect(hint({ name: "GitHub Copilot", driverKind: "copilotAgent", access: "subscription", install: driver("copilotAgent").install,
      snapshot: { state: "unavailable", reason: "GitHub Copilot isn't installed on this computer.", authenticated: false } }).why).toBe("not installed");
  });

  it("leaves no engine without why and how to connect, whatever stops it", () => {
    const snapshots: Array<ProviderSnapshot | undefined> = [undefined, notInstalled, signedOut, { state: "available", authenticated: true }, { ...notInstalled, installing: true }];
    for (const one of BUILT_IN_DRIVERS) {
      for (const snapshot of snapshots) {
        for (const signIn of [undefined, { method: "device-code" }]) {
          for (const access of [one.metadata.access, "api" as const]) {
            const line = hint({ name: one.metadata.displayName, driverKind: one.driverKind, access, install: one.install, signIn, snapshot,
              ...(one.metadata.signInAccount ? { account: one.metadata.signInAccount } : {}) });
            expect(line.why.trim(), one.driverKind).not.toBe("");
            expect(line.connect.trim(), one.driverKind).not.toBe("");
          }
        }
      }
    }
  });
});

describe("what the hints cost", () => {
  it("costs nothing outside the list_models call: no prompt line about engines rides every turn", () => {
    expect(botPersona({ name: "MausBot", defaultBot: {} })).not.toMatch(/list_models|API key|sign in/u);
  });
});

describe("list_models on a fresh install with nothing set up", () => {
  const registry = (snapshot: (kind: string) => ProviderSnapshot) => {
    const live = Object.entries(DEFAULT_FLEET).map(([instanceId, entry]) => {
      const kind = driver(entry.driver);
      return { instanceId, driverKind: entry.driver, displayName: entry.displayName ?? kind.metadata.displayName, enabled: true, access: entry.access ?? kind.metadata.access,
        models: kind.models, adapter: { capabilities: {} }, account: kind.metadata.signInAccount,
        // Pinned: whether Google publishes a runtime to download depends on the platform the test runs on.
        install: entry.driver === "antigravityAgent" ? managed : kind.install,
        signIn: ["antigravityAgent", "codex", "claudeAgent", "kimiAgent", "grokBuild"].includes(entry.driver) ? { method: "browser" } : undefined };
    });
    const byId = new Map(live.map((one) => [one.instanceId, one]));
    const hints = createEngineHints({
      registry: {
        get: (id) => byId.get(id) ?? null, knownSnapshot: (id) => snapshot(byId.get(id)!.driverKind),
        connection: (id) => ({ install: byId.get(id)!.install, signIn: byId.get(id)!.signIn, account: byId.get(id)!.account }), entries: () => [],
      },
      access: (id) => byId.get(id)?.access, managed: () => false, policy: () => undefined,
    });
    return { live: live as unknown as MenuEngine[], hints };
  };

  it("names every engine with why and how, grouped, in a few hundred bytes more than the names alone", () => {
    const { live, hints } = registry(() => notInstalled);
    const current = { instanceId: "githubCopilot", model: "" };
    const menu = modelMenu({ engines: live, current, pinned: [], refusal: () => null, down: (engine) => hints.hint(engine.instanceId) });
    const named = menu.unavailable!.flatMap((group) => group.engines);
    expect(named.toSorted()).toEqual(live.map((engine) => engine.displayName!).toSorted());
    for (const group of menu.unavailable!) expect(group.why && group.connect).toBeTruthy();
    // Before: the names alone. The lines repeat once per group, not once per engine.
    const before = JSON.stringify({ current, engines: [], unavailable: named });
    const added = JSON.stringify(menu).length - before.length;
    expect(menu.unavailable!.length).toBeLessThanOrEqual(7);
    expect(added).toBeLessThan(1_000);
  });
});
