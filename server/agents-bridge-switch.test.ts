// The harness side of the agents tool bridge (drivers/agents-bridge.ts): the
// switch, the one decision for a turn (which bots, which engines), what the
// prompt builder says on the strength of it, and the name a bridged call is
// given. What the proxy then lists and runs is drivers/agents-bridge.test.ts
// and drivers/agents-proxy.test.ts; its bytes are
// drivers/agents-bridge-wire.test.ts; the mounts that start it unbridged are
// agents-bridge-gates.test.ts.
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { describe, expect, it, vi } from "vitest";
import {
  AGENTS_PROXY_ENV,
  TOOL_BRIDGE_ENV,
  agentsProxyLaunch,
  agentsToolBridgeEnabled,
  agentsToolBridgeEnv,
  agentsToolBridgeRefusal,
  applyAgentsBridge,
  bridgedAgents,
  bridgedToolTitle,
  engineBridgeRefusal,
  turnEngine,
  type BridgeEngine,
} from "./agents-bridge-switch.ts";
import { parseConfigPatch, parseStoredConfig } from "./config.ts";
import { BRIDGE_HOT_TOOL_NAMES, FIND_TOOL, USE_TOOL, agentsToolBridged } from "./drivers/agents-bridge.ts";
import { SPAWNED_PROXIES } from "./proxy-paths.ts";
import { availableTools } from "./drivers/agents-catalog.ts";
import { WATCHER_OPTIONS_CARD_BOT_ID } from "../shared/options-card.ts";
import { AGENTS_TOOL_BRIDGE_PROMPT, buildSystemPrompt, type PromptPart } from "./system-prompt.ts";

const ON = { features: { agentsToolBridge: true } };
const COPILOT: BridgeEngine = { driverKind: "copilotAgent", instanceId: "githubCopilot" };
// as much of a bot record as the decision reads: one with no tool selection
const bot: { id: string; toolScope?: unknown } = { id: "bot-1" };
const off = { [TOOL_BRIDGE_ENV]: "0" };

describe("the agents tool bridge switch", () => {
  it("is off unless switched on", () => {
    expect(agentsToolBridgeEnabled({}, {})).toBe(false);
    expect(agentsToolBridgeEnabled({ features: {} }, {})).toBe(false);
    expect(agentsToolBridgeEnabled({ features: { agentsToolBridge: false } }, {})).toBe(false);
    expect(agentsToolBridgeEnabled(parseStoredConfig({ features: { skillAuthoring: true, sharedComputers: true } }), {})).toBe(false);
  });

  it("is switched on by the config key or by OMB_AGENTS_TOOL_BRIDGE=1", () => {
    expect(agentsToolBridgeEnabled(ON, {})).toBe(true);
    expect(agentsToolBridgeEnabled({}, { OMB_AGENTS_TOOL_BRIDGE: "1" })).toBe(true);
    expect(TOOL_BRIDGE_ENV).toBe("OMB_AGENTS_TOOL_BRIDGE");
  });

  it("lets the environment override the saved setting either way, and ignores any other value", () => {
    expect(agentsToolBridgeEnabled(ON, { OMB_AGENTS_TOOL_BRIDGE: "0" })).toBe(false);
    expect(agentsToolBridgeEnabled({ features: { agentsToolBridge: false } }, { OMB_AGENTS_TOOL_BRIDGE: "1" })).toBe(true);
    for (const value of ["", "true", "yes", "on", "2"]) {
      expect(agentsToolBridgeEnabled({}, { OMB_AGENTS_TOOL_BRIDGE: value }), value).toBe(false);
      expect(agentsToolBridgeEnabled(ON, { OMB_AGENTS_TOOL_BRIDGE: value }), value).toBe(true);
    }
  });

  it("is a saved setting like the other feature flags: kept by a patch and by the stored file, a boolean only", () => {
    expect(parseConfigPatch({ features: { agentsToolBridge: true } })).toEqual({ features: { agentsToolBridge: true } });
    expect(parseStoredConfig({ features: { agentsToolBridge: true, browser: true } })).toEqual({ features: { agentsToolBridge: true, browser: true } });
    expect(agentsToolBridgeEnabled(parseStoredConfig({ features: { agentsToolBridge: true } }), {})).toBe(true);
    expect(() => parseConfigPatch({ features: { agentsToolBridge: "yes" } })).toThrow("features.agentsToolBridge");
    // the other flags are still read beside it, and an unknown one still drops
    expect(parseConfigPatch({ features: { agentsToolBridge: false, showToolCalls: true, skillRecorder: true } })).toEqual({ features: { agentsToolBridge: false, showToolCalls: true } });
  });
});

describe("which engines a turn is bridged on", () => {
  it("none: GitHub Copilot keeps its own tool permissions, and a turn with no engine has nothing to bridge", () => {
    expect(engineBridgeRefusal(COPILOT)).toBe("this engine keeps its own tool permissions");
    expect(engineBridgeRefusal(null)).toBe("no engine");
    expect(engineBridgeRefusal(undefined)).toBe("no engine");
    expect(agentsToolBridgeRefusal(ON, bot, COPILOT, {})).toBe("this engine keeps its own tool permissions");
    expect(agentsToolBridgeEnv(ON, bot, COPILOT, { OMB_AGENTS_TOOL_BRIDGE: "1" })).toEqual(off);
  });

  it("describes a turn's engine from what the harness holds: the instance, its config, its last snapshot and the turn's folder", () => {
    const configs = { githubCopilot: { driver: "copilotAgent", config: { cli: "/bin/copilot" }, environment: { COPILOT_HOME: "/x" } } };
    expect(turnEngine({ instanceId: "githubCopilot", driverKind: "copilotAgent" }, configs, { version: "1.0.106" }, "/work/site")).toEqual({
      driverKind: "copilotAgent", instanceId: "githubCopilot", config: { cli: "/bin/copilot" }, environment: { COPILOT_HOME: "/x" }, version: "1.0.106", cwd: "/work/site",
    });
    expect(turnEngine({ instanceId: "other", driverKind: "copilotAgent" }, {}, undefined, undefined)).toEqual({ driverKind: "copilotAgent", instanceId: "other" });
  });
});

describe("which bots a turn is bridged for", () => {
  it("writes the switch on every turn, so a value inherited from the server's own environment cannot stand in", () => {
    expect(agentsToolBridgeEnv({}, bot, COPILOT, {})).toEqual(off);
    expect(Object.keys(agentsToolBridgeEnv(ON, bot, COPILOT, {}))).toEqual([TOOL_BRIDGE_ENV]);
    expect(agentsToolBridgeRefusal({}, bot, COPILOT, {})).toBe("the switch is off");
    expect(agentsToolBridgeRefusal(ON, { ...bot, toolScope: { deny: ["mcp:agents:vm_exec"] } }, COPILOT, {})).toBe("the bot has a tool selection");
    expect(agentsToolBridgeEnv(ON, null, COPILOT, {})).toEqual(off);
  });

  it("starts every agents proxy unbridged until a turn's decision says otherwise", () => {
    expect(agentsProxyLaunch()).toEqual({ command: process.execPath, args: [SPAWNED_PROXIES.agents] });
    expect(AGENTS_PROXY_ENV).toEqual({ ELECTRON_RUN_AS_NODE: "1", OMB_AGENTS_TOOL_BRIDGE: "0" });
  });

  it("writes the decision into the integration a turn mounts over whatever it carried, and leaves the rest alone", () => {
    const agents = { command: "node", args: ["agents-proxy.js"], env: { OMB_BOT_ID: "bot-1", OMB_AGENTS_TOOL_BRIDGE: "1", OMB_COMMS_TOKEN: "t" } };
    const mounted = bridgedAgents("thread-mount", agents, ON, bot, COPILOT, {});
    expect(mounted).toEqual({ command: "node", args: ["agents-proxy.js"], env: { OMB_BOT_ID: "bot-1", OMB_AGENTS_TOOL_BRIDGE: "0", OMB_COMMS_TOKEN: "t" } });
    expect(agents.env.OMB_AGENTS_TOOL_BRIDGE).toBe("1");
    expect(bridgedAgents("thread-mount-none", undefined, ON, bot, COPILOT, {})).toBeUndefined();
    expect(agentsToolBridged(mounted)).toBe(false);
    for (const none of [undefined, {}, { env: {} }, { env: { OMB_AGENTS_TOOL_BRIDGE: "true" } }]) expect(agentsToolBridged(none)).toBe(false);
    const integrations: { agents?: typeof agents; composio?: { env: Record<string, string> } } = { composio: { env: { KEY: "k" } } };
    applyAgentsBridge("thread-apply-none", integrations, ON, bot, COPILOT, {});
    expect(integrations).toEqual({ composio: { env: { KEY: "k" } } });
  });

  it("leaves a use_tool row alone on a turn that was not bridged: it is some other server's tool of that name", () => {
    const mounted = { agents: { command: "node", args: [] as string[], env: { OMB_AGENTS_TOOL_BRIDGE: "1" } } };
    applyAgentsBridge("thread-title", mounted, ON, bot, COPILOT, {});
    expect(bridgedToolTitle("thread-title", "use_tool", { name: "list_triggers" })).toBe("use_tool");
  });
});

describe("the decision cannot fail a turn", () => {
  it("answers no bridge when something it reads throws, and names only the error's class and code", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const unreadable = { get toolScope(): unknown { throw Object.assign(new Error("EACCES: /Users/someone/secret"), { code: "EACCES" }); } };
      expect(agentsToolBridgeRefusal(ON, unreadable, COPILOT, {})).toBe("the decision failed");
      expect(warn).toHaveBeenCalledWith("[agents] the tool bridge decision failed (Error EACCES); the turn is not bridged");
      expect(JSON.stringify(warn.mock.calls)).not.toContain("/Users/someone");
    } finally {
      warn.mockRestore();
    }
  });
});

describe("what the prompt builder and the Activity log load", () => {
  it("is no engine driver: the rule's text and the question of whether a turn is bridged need none", async () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const loaded = async (entry: string) => {
      const result = await build({ entryPoints: [join(here, entry)], bundle: true, platform: "node", format: "esm", write: false, metafile: true, logLevel: "silent", packages: "external" });
      return Object.keys(result.metafile.inputs);
    };
    for (const entry of ["system-prompt.ts", "activity.ts", "agents-bridge-names.ts", "mcp-gate.ts", "drivers/agents-proxy.ts"]) {
      const inputs = await loaded(entry);
      const drivers = inputs.filter((input) => /server\/drivers\/acp\/|agents-bridge-switch\.ts$/.test(input));
      expect(drivers, entry).toEqual([]);
    }
  }, 60_000);
});

describe("the prompt of a bridged turn", () => {
  const parts: PromptPart[] = [
    { id: "routine", label: "Routines", text: " If the user explicitly asks to schedule routines, use list_triggers and create_trigger." },
    { id: "memory", label: "Memory", text: "\nMEMORY: the deploy script lives in scripts/." },
    { id: "credential", label: "Credentials", text: " Use request_credential for a missing key." },
  ];
  const bridged = { env: { OMB_AGENTS_TOOL_BRIDGE: "1", OMB_BOT_ID: "bot-1" } };

  it("is unchanged, to the byte, without the bridge", () => {
    // With the agents tools mounted the reply habits also say how to publish; nothing else differs.
    expect(buildSystemPrompt("You are Kiwi.", "Be brief.", parts, undefined)).toEqual(buildSystemPrompt("You are Kiwi.", "Be brief.", parts));
    const plain = buildSystemPrompt("You are Kiwi.", "Be brief.", parts, { env: {} });
    expect(buildSystemPrompt("You are Kiwi.", "Be brief.", parts, { env: { OMB_AGENTS_TOOL_BRIDGE: "0" } })).toEqual(plain);
    expect(buildSystemPrompt("You are Kiwi.", "Be brief.", parts, { env: {} })).toEqual(plain);
    expect(buildSystemPrompt("You are Kiwi.", "Be brief.", parts, {})).toEqual(plain);
    expect(plain.text).not.toContain(FIND_TOOL);
    expect(plain.sections.map((section) => section.id)).toEqual(["persona", "soul", "routine", "memory", "credential", "reply-habits"]);
  });

  it("has the section only when this turn was asked to bridge, once, right after the soul", () => {
    const built = buildSystemPrompt("You are Kiwi.", "Be brief.", parts, bridged);
    expect(built.sections.map((section) => section.id)).toEqual(["persona", "soul", "tool-bridge", "routine", "memory", "credential", "reply-habits"]);
    const section = built.sections.find((entry) => entry.id === "tool-bridge")!;
    expect(section.text).toBe(AGENTS_TOOL_BRIDGE_PROMPT);
    expect(section.bytes).toBe(Buffer.byteLength(AGENTS_TOOL_BRIDGE_PROMPT, "utf8"));
    expect(built.text.split(AGENTS_TOOL_BRIDGE_PROMPT)).toHaveLength(2);
    // every other section is exactly what it was
    const plain = buildSystemPrompt("You are Kiwi.", "Be brief.", parts, { env: {} });
    expect(built.sections.filter((entry) => entry.id !== "tool-bridge")).toEqual(plain.sections);
    expect(built.text.replace(AGENTS_TOOL_BRIDGE_PROMPT, "")).toBe(plain.text);
    // the decision's own output is what switches it: off for an engine or a bot that is turned down
    for (const [agents, has] of [
      [bridged, true],
      [{ env: agentsToolBridgeEnv(ON, bot, COPILOT, {}) }, false],
      [{ env: agentsToolBridgeEnv(ON, { toolScope: { deny: ["mcp:agents:vm_exec"] } }, COPILOT, {}) }, false],
      [{ env: agentsToolBridgeEnv({}, bot, COPILOT, {}) }, false],
    ] as const) {
      expect(buildSystemPrompt("You are Kiwi.", "", parts, agents).sections.some((entry) => entry.id === "tool-bridge")).toBe(has);
    }
  });

  it("never names a tool the bridge may have hidden, so it cannot send a bot to call one directly", () => {
    const everyTool = availableTools({ skillAuthoring: true, sharedComputers: true, voiceNotes: true, cloudHome: false, chief: true, botId: WATCHER_OPTIONS_CARD_BOT_ID }).map((tool) => tool.name);
    expect(everyTool.length).toBeGreaterThan(BRIDGE_HOT_TOOL_NAMES.size);
    for (const tool of everyTool) expect(AGENTS_TOOL_BRIDGE_PROMPT, tool).not.toContain(tool);
  });

  it("reads true when the bridge tools are not in the turn's list after all", () => {
    // A tool selection saved after the prompt was built gives the turn an
    // unbridged proxy at its mount. So nothing is said about find_tool or
    // use_tool except on the condition that they are listed, and what is
    // said without that condition is true of every turn.
    const sentences = AGENTS_TOOL_BRIDGE_PROMPT.trim().split(/(?<=\.)\s+/);
    const aboutTheBridge = sentences.filter((sentence) => sentence.includes(FIND_TOOL) || sentence.includes(USE_TOOL));
    expect(aboutTheBridge).toHaveLength(1);
    expect(aboutTheBridge[0]!.startsWith(`If ${FIND_TOOL} and ${USE_TOOL} are in your tool list, `)).toBe(true);
    expect(sentences.filter((sentence) => !aboutTheBridge.includes(sentence))).toEqual(["A tool that is in your tool list is always called directly."]);
    // one sentence-run, joined to its neighbours like every other section
    expect(AGENTS_TOOL_BRIDGE_PROMPT.startsWith(" ")).toBe(true);
    expect(AGENTS_TOOL_BRIDGE_PROMPT).not.toMatch(/\n/);
  });

  it("rides the volatile half, so a bot's bridged and unbridged runs share one cached prefix", () => {
    const first = buildSystemPrompt("You are Kiwi.", "Be brief.", parts, bridged);
    const unbridged = buildSystemPrompt("You are Kiwi.", "Be brief.", parts, { env: { OMB_AGENTS_TOOL_BRIDGE: "0" } });
    const later = buildSystemPrompt("You are Kiwi.", "Be brief.", parts.map((part) => part.id === "memory" ? { ...part, text: "\nMEMORY: the deploy script moved to tools/." } : part), bridged);
    expect(first.volatile).toContain(AGENTS_TOOL_BRIDGE_PROMPT);
    expect(first.stable).not.toContain(FIND_TOOL);
    expect(first.stable).toBe(unbridged.stable);
    // ahead of every other volatile section, as it sits right after the soul in the whole prompt
    expect(first.volatile.startsWith(AGENTS_TOOL_BRIDGE_PROMPT)).toBe(true);
    expect(later.stable).toBe(first.stable);
    expect(later.volatile).not.toBe(first.volatile);
    // and it is the same text for every bot and every turn that has it
    expect(buildSystemPrompt("You are Pip.", "", [], { env: { OMB_AGENTS_TOOL_BRIDGE: "1", OMB_CHIEF_OF_STAFF: "1" } }).sections.find((entry) => entry.id === "tool-bridge")!.text).toBe(AGENTS_TOOL_BRIDGE_PROMPT);
  });
});
