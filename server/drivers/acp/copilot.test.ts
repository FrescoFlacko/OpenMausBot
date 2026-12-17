import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DATA_DIR, ensureDirs, instanceConfigs } from "../../config.ts";
import type { ProviderInstance } from "../../contracts.ts";
import { recordEvents, type EventRecorder } from "../../testing/events.ts";
import { removeTempDir } from "../../testing/cleanup.ts";
import { BUILT_IN_DRIVERS } from "../builtIn.ts";
import { HANDOFF_CLI, SPAWNED_PROXIES } from "../../proxy-paths.ts";
import { startFakeHttpMcp } from "../../testing/fake-http-mcp-server.ts";
import {
  classifyCopilotError, CopilotAgentDriver, copilotModelLabel, copilotServerNames, copilotSignedIn, forgetCopilotDiscoverySession, resolveCopilotModels,
} from "./copilot.ts";
import { carriedFromHost, copilotBotHomePath, copilotHomeLinks, copilotHomesRoot, prepareCopilotHome, removeCopilotBotHome } from "./copilot-home.ts";

const FAKE_CLI = join(dirname(fileURLToPath(import.meta.url)), "../../testing/fake-acp-cli.ts");
// The session opens on the first model, as Copilot CLI opens on the person's last terminal pick, not on Auto.
const MODELS = "claude-haiku-4.5,auto,gpt-5.6-luna";
const VARIANTS = JSON.stringify({
  "claude-haiku-4.5": { id: "reasoning_effort", currentValue: "medium", options: [{ value: "low", name: "low" }, { value: "medium", name: "medium" }] },
});
const NO_TOKENS = { COPILOT_GITHUB_TOKEN: "", GH_TOKEN: "", GITHUB_TOKEN: "" };
const PROBE_WAIT = 30_000;

describe("GitHub Copilot ACP driver", () => {
  let scratch: string;
  let instance: ProviderInstance | undefined;
  let recorder: EventRecorder | undefined;

  beforeEach(() => {
    ensureDirs();
    scratch = mkdtempSync(join(tmpdir(), "omb-copilot-contract-"));
  });
  afterEach(async () => {
    recorder?.stop();
    await instance?.dispose();
    instance = undefined;
    recorder = undefined;
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    await removeTempDir(scratch);
  });

  async function create(environment: Record<string, string> = {}) {
    instance = await CopilotAgentDriver.create({
      instanceId: `copilot-contract-${Math.random().toString(36).slice(2)}`, displayName: "GitHub Copilot", enabled: true,
      environment: { FAKE_ACP_MODELS: MODELS, FAKE_ACP_VARIANTS: VARIANTS, FAKE_ACP_REJECT_STDIO_MCP: "1",
        FAKE_ACP_DUMP: join(scratch, "launch.json"), ...environment },
      config: { cli: FAKE_CLI, fullAuto: false },
    });
    recorder = recordEvents(instance.adapter);
    return { instance, recorder };
  }

  const prompts = () => readFileSync(join(scratch, "launch.json.prompts.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line));
  /** Each probe is its own process; the fake appends one line per request with its pid. */
  const probe = (name: string, extra: Record<string, string> = {}) => {
    const rpc = join(scratch, `${name}.rpc.jsonl`);
    return {
      env: { ...process.env, ...NO_TOKENS, FAKE_ACP_MODELS: MODELS, FAKE_ACP_RPC_APPEND_FILE: rpc, COPILOT_HOME: join(scratch, name), ...extra },
      launches: () => existsSync(rpc) ? new Set(readFileSync(rpc, "utf8").trim().split("\n").map((line) => JSON.parse(line))
        .filter((entry) => entry.method === "initialize").map((entry) => entry.pid)).size : 0,
    };
  };

  it("is a built-in engine in fresh and existing fleets, beside a person's own custom Copilot instance", () => {
    expect(BUILT_IN_DRIVERS.some((driver) => driver.driverKind === "copilotAgent")).toBe(true);
    expect(instanceConfigs({}).githubCopilot?.driver).toBe("copilotAgent");
    const existing = instanceConfigs({ instances: {
      claude: { driver: "claudeAgent" },
      copilot: { driver: "customAcp", config: { cli: "copilot --acp --stdio" } },
    } });
    expect(existing.githubCopilot?.driver).toBe("copilotAgent");
    expect(existing.copilot?.driver).toBe("customAcp");
    expect(CopilotAgentDriver.metadata.access).toBe("subscription");
    expect(CopilotAgentDriver.models).toEqual({ default: "auto", options: [{ id: "auto", label: "Auto" }] });
  });

  it("lists the advertised models with Auto as the default and each model's own effort levels, without a prompt", async () => {
    const catalog = await resolveCopilotModels(probe("catalog", { FAKE_ACP_VARIANTS: VARIANTS }).env, { cli: FAKE_CLI });
    expect(catalog.default).toBe("auto");
    expect(catalog.options.map((option) => option.id)).toEqual(["claude-haiku-4.5", "auto", "gpt-5.6-luna"]);
    expect(catalog.options.some((option) => option.custom)).toBe(false);
    expect(catalog.options.find((option) => option.id === "claude-haiku-4.5")?.variants).toEqual([
      { id: "low", label: "low" }, { id: "medium", label: "medium" },
    ]);
  });

  it("labels a model with its premium request multiplier and ignores anything else in _meta", () => {
    const sessionNew = { configOptions: [{ id: "model", type: "select", category: "model", options: [
      { value: "claude-haiku-4.5", name: "Claude Haiku 4.5", _meta: { copilotUsage: "0.33x" } },
      { value: "odd", name: "Odd", _meta: { copilotUsage: "<b>free</b>" } },
      { value: "auto", name: "Auto", _meta: null },
    ] }] };
    expect(copilotModelLabel({ id: "claude-haiku-4.5", label: "Claude Haiku 4.5" }, sessionNew)).toBe("Claude Haiku 4.5 · 0.33x");
    expect(copilotModelLabel({ id: "odd", label: "Odd" }, sessionNew)).toBe("Odd");
    expect(copilotModelLabel({ id: "auto", label: "Auto" }, sessionNew)).toBe("Auto");
    expect(copilotModelLabel({ id: "auto", label: "Auto" }, null)).toBe("Auto");
  });

  it("tells a missing login apart from a reachable agent", async () => {
    const out = probe("signed-out", { FAKE_ACP_MODE: "auth-required" });
    expect(await copilotSignedIn(out.env, { cli: FAKE_CLI }, PROBE_WAIT)).toBe(false);
    expect(await copilotSignedIn(probe("signed-in").env, { cli: FAKE_CLI }, PROBE_WAIT)).toBe(true);
    // Only a refusal that names the login proves it missing; the turn reports anything else.
    expect(await copilotSignedIn(probe("unreachable").env, { cli: join(scratch, "missing-copilot") }, PROBE_WAIT)).toBe(true);
    const failure = join(scratch, "session-new-error.json");
    writeFileSync(failure, JSON.stringify({ code: -32000, message: "session already active in this agent" }));
    const busy = probe("busy", { FAKE_ACP_RPC_FAILURE_METHOD: "session/new", FAKE_ACP_RPC_FAILURE_FILE: failure });
    expect(await copilotSignedIn(busy.env, { cli: FAKE_CLI }, PROBE_WAIT)).toBe(true);
    expect(busy.launches()).toBe(1);
  });

  it("asks the CLI about a token in the environment too, and again once the token changes", async () => {
    const expired = probe("token", { FAKE_ACP_MODE: "auth-required", COPILOT_GITHUB_TOKEN: "expired-fixture-token" });
    expect(await copilotSignedIn(expired.env, { cli: FAKE_CLI }, PROBE_WAIT)).toBe(false);
    expect(expired.launches()).toBe(1);
    const renewed = { ...expired.env, FAKE_ACP_MODE: "happy", COPILOT_GITHUB_TOKEN: "renewed-fixture-token" };
    expect(await copilotSignedIn(renewed, { cli: FAKE_CLI }, PROBE_WAIT)).toBe(true);
    expect(expired.launches()).toBe(2);
  });

  it("keys the sign-in answer on the Copilot home the CLI would use, HOME included", async () => {
    const { COPILOT_HOME: _unset, ...base } = probe("by-home", { FAKE_ACP_MODE: "auth-required" }).env;
    const homeVar = process.platform === "win32" ? "USERPROFILE" : "HOME";
    const first = { ...base, [homeVar]: join(scratch, "home-a") };
    expect(await copilotSignedIn(first, { cli: FAKE_CLI }, PROBE_WAIT)).toBe(false);
    const second = { ...base, FAKE_ACP_MODE: "happy", [homeVar]: join(scratch, "home-b") };
    expect(await copilotSignedIn(second, { cli: FAKE_CLI }, PROBE_WAIT)).toBe(true);
  });

  it("starts one probe for concurrent and repeated checks, and none after a catalog refresh", async () => {
    const shared = probe("shared");
    const answers = await Promise.all([1, 2, 3].map(() => copilotSignedIn(shared.env, { cli: FAKE_CLI }, PROBE_WAIT)));
    expect(answers).toEqual([true, true, true]);
    expect(await copilotSignedIn(shared.env, { cli: FAKE_CLI }, PROBE_WAIT)).toBe(true);
    expect(shared.launches()).toBe(1);
    const refreshed = probe("refreshed");
    await resolveCopilotModels(refreshed.env, { cli: FAKE_CLI });
    expect(await copilotSignedIn(refreshed.env, { cli: FAKE_CLI }, PROBE_WAIT)).toBe(true);
    expect(refreshed.launches()).toBe(1);
  });

  it("checks a missing login again after a minute, not on every snapshot", async () => {
    const out = probe("expiring", { FAKE_ACP_MODE: "auth-required" });
    const now = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(now);
    expect(await copilotSignedIn(out.env, { cli: FAKE_CLI }, PROBE_WAIT)).toBe(false);
    await new Promise((resolve) => setImmediate(resolve));
    clock.mockReturnValue(now + 30_000);
    expect(await copilotSignedIn(out.env, { cli: FAKE_CLI }, PROBE_WAIT)).toBe(false);
    expect(out.launches()).toBe(1);
    clock.mockReturnValue(now + 61_000);
    expect(await copilotSignedIn(out.env, { cli: FAKE_CLI }, PROBE_WAIT)).toBe(false);
    expect(out.launches()).toBe(2);
  });

  it("keeps a failure that says nothing about the login for seconds, not minutes", async () => {
    const failure = join(scratch, "unproven-error.json");
    writeFileSync(failure, JSON.stringify({ code: -32603, message: "internal error" }));
    const flaky = probe("unproven", { FAKE_ACP_RPC_FAILURE_METHOD: "session/new", FAKE_ACP_RPC_FAILURE_FILE: failure });
    const now = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(now);
    expect(await copilotSignedIn(flaky.env, { cli: FAKE_CLI }, PROBE_WAIT)).toBe(true);
    await new Promise((resolve) => setImmediate(resolve));
    clock.mockReturnValue(now + 10_000);
    expect(await copilotSignedIn(flaky.env, { cli: FAKE_CLI }, PROBE_WAIT)).toBe(true);
    expect(flaky.launches()).toBe(1);
    clock.mockReturnValue(now + 16_000);
    expect(await copilotSignedIn(flaky.env, { cli: FAKE_CLI }, PROBE_WAIT)).toBe(true);
    expect(flaky.launches()).toBe(2);
  });

  it("answers within the wait from the last probe while a hung one runs on, and offers the engine before any answer", async () => {
    const slow = probe("slow", { FAKE_ACP_MODE: "auth-required" });
    const now = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(now);
    expect(await copilotSignedIn(slow.env, { cli: FAKE_CLI }, PROBE_WAIT)).toBe(false);
    await new Promise((resolve) => setImmediate(resolve));
    clock.mockReturnValue(now + 61_000);
    // The next probe never gets past initialize, as with a `copilot` on PATH that does not speak ACP.
    const hung = { ...slow.env, FAKE_ACP_MODE: "hang-initialize" };
    expect(await copilotSignedIn(hung, { cli: FAKE_CLI }, 50)).toBe(false);
    expect(await copilotSignedIn(hung, { cli: FAKE_CLI }, 50)).toBe(false);
    const never = probe("never-answered", { FAKE_ACP_MODE: "hang-initialize" });
    expect(await copilotSignedIn(never.env, { cli: FAKE_CLI }, 50)).toBe(true);
    await Promise.all([copilotSignedIn(hung, { cli: FAKE_CLI }, PROBE_WAIT), copilotSignedIn(never.env, { cli: FAKE_CLI }, PROBE_WAIT)]);
    expect([slow.launches(), never.launches()]).toEqual([2, 1]);
  }, 60_000);

  it("starts nothing when the instance is created, so a `copilot` on PATH costs no launch", async () => {
    await create();
    expect(existsSync(join(scratch, "launch.json"))).toBe(false);
    expect(instance!.models.default).toBe("auto");
  });

  it("removes only the session folder the discovery itself left behind", async () => {
    const home = join(scratch, "copilot-home");
    // The fields and their plain-scalar style are Copilot CLI 1.0.105's own workspace.yaml.
    const session = (id: string, cwd: string, client = "openmausbot-model-discovery") => {
      mkdirSync(join(home, "session-state", id, "checkpoints"), { recursive: true });
      writeFileSync(join(home, "session-state", id, "workspace.yaml"), `id: ${id}\ncwd: ${cwd}\nclient_name: ${client}\nuser_named: false\n`
        + "summary_count: 0\nfork_count: 0\ncreated_at: 2026-10-28T01:45:38.058Z\nupdated_at: 2026-10-28T01:45:38.116Z\n");
      return join(home, "session-state", id);
    };
    const env = { COPILOT_HOME: home };
    const ours = session("ours", join(scratch, "omb-acp-models-x"));
    await forgetCopilotDiscoverySession({ sessionId: "ours", cwd: join(scratch, "omb-acp-models-x"), env });
    expect(existsSync(ours)).toBe(false);
    // A quoted value, a trailing separator or (on Windows) another case still names the same folder.
    const quoted = session("quoted", JSON.stringify(join(scratch, "omb-acp-models-y")));
    await forgetCopilotDiscoverySession({ sessionId: "quoted", cwd: join(scratch, "omb-acp-models-y"), env });
    const spelled = session("spelled", `${process.platform === "win32" ? join(scratch, "OMB-ACP-MODELS-Z") : join(scratch, "omb-acp-models-z")}${sep}`);
    await forgetCopilotDiscoverySession({ sessionId: "spelled", cwd: join(scratch, "omb-acp-models-z"), env });
    expect([existsSync(quoted), existsSync(spelled)]).toEqual([false, false]);
    const person = session("person", join(scratch, "project"), "copilot-cli");
    await forgetCopilotDiscoverySession({ sessionId: "person", cwd: join(scratch, "project"), env });
    const elsewhere = session("elsewhere", join(scratch, "other"));
    await forgetCopilotDiscoverySession({ sessionId: "elsewhere", cwd: join(scratch, "omb-acp-models-x"), env });
    await forgetCopilotDiscoverySession({ sessionId: "../copilot-home", cwd: join(scratch, "omb-acp-models-x"), env });
    expect([existsSync(person), existsSync(elsewhere), existsSync(home)]).toEqual([true, true, true]);
  });

  it("reads -32000 as a missing login only when the agent says so", () => {
    expect(classifyCopilotError({ code: -32000, message: "Authentication required" })).toBe("invalid_credentials");
    expect(classifyCopilotError({ code: -32000, message: "Not logged in" })).toBe("invalid_credentials");
    expect(classifyCopilotError({ code: -32000, message: "session already active in this agent" })).toBeUndefined();
    expect(classifyCopilotError({ code: -32603, message: "auth service unavailable" })).toBeUndefined();
    expect(classifyCopilotError({ code: -32000, message: "Invalid token" })).toBe("invalid_credentials");
    expect(classifyCopilotError({ code: -32000, message: "Not signed in. Run `copilot login`." })).toBe("invalid_credentials");
    for (const message of ["Your GitHub token has expired", "Token expired", "GitHub token is invalid", "Unauthorized", "authentication failed", "Bad credentials"]) {
      expect(classifyCopilotError({ code: -32000, message }), message).toBe("invalid_credentials");
    }
    for (const message of [
      "prompt exceeds the max tokens for this model", "context window token limit reached", "commit author unknown", "tool not authorized by policy",
      // Another server's credentials, not the Copilot login.
      "No token provided for MCP server github", "missing credentials for MCP server foo", "no authentication method configured for MCP server",
      "MCP server returned 401 Unauthorized", "no auth", "missing credentials",
    ]) {
      expect(classifyCopilotError({ code: -32000, message }), message).toBeUndefined();
    }
  });

  it("runs the picked model through ACP, never argv, and keeps the broker in charge of permissions", async () => {
    vi.stubEnv("COPILOT_ALLOW_ALL", "true");
    vi.stubEnv("GITHUB_TOKEN", "server-wide-fixture-token");
    const { instance, recorder } = await create({ GH_TOKEN: "engine-fixture-token", copilot_allow_all: "true" });
    const { turnId } = await instance.adapter.sendTurn({ threadId: "copilot-chat", text: "hello", model: "claude-haiku-4.5", approvalMode: "ask" });
    await recorder.until((event) => event.type === "turn.completed" && event.turnId === turnId);
    expect(recorder.events.every((event) => event.provider === "copilotAgent")).toBe(true);
    const launch = JSON.parse(readFileSync(join(scratch, "launch.json"), "utf8"));
    expect(launch.argv.slice(-2)).toEqual(["--acp", "--stdio"]);
    // An org that allowlists only its own MCP servers refuses any other, and the person's own ones stay on.
    expect(launch.argv).not.toContain("--additional-mcp-config");
    expect(launch.argv).not.toContain("--disable-builtin-mcps");
    expect(launch.env.COPILOT_ALLOW_ALL).toBeUndefined();
    expect(launch.env.GITHUB_TOKEN).toBeUndefined();
    expect(launch.env.GH_TOKEN).toBe("engine-fixture-token");
    expect(prompts().at(-1)).toMatchObject({ model: "claude-haiku-4.5" });
  });

  it("turns Copilot's session/request_permission into an approval card and answers with the person's choice", async () => {
    const answer = join(scratch, "permission.txt");
    const { instance, recorder } = await create({ FAKE_ACP_MODE: "permission", FAKE_ACP_PERMISSION_ANSWER: answer });
    const { turnId } = await instance.adapter.sendTurn({ threadId: "copilot-permission", text: "edit", model: "auto", approvalMode: "ask" });
    const ask = await recorder.until((event) => event.type === "request.opened");
    expect(ask.provider).toBe("copilotAgent");
    expect(await instance.adapter.respondToRequest("copilot-permission", ask.requestId!, { behavior: "deny" })).toBe("rejected");
    await recorder.until((event) => event.type === "turn.completed" && event.turnId === turnId);
    expect(readFileSync(answer, "utf8")).toBe("reject");
  });

  it("connects the agents tools even when Copilot rejects ACP stdio servers", async () => {
    const { instance, recorder } = await create({ FAKE_ACP_MODE: "mcp-tools", OMB_COPILOT_CUSTOM_MCP: "1" });
    const browser = await startFakeHttpMcp({
      tools: [{ name: "agent_browser_open", inputSchema: { type: "object", properties: {} } }],
    });
    try {
      const { turnId } = await instance.adapter.sendTurn({
        threadId: "copilot-tools", text: "Which automation controls are available?", model: "auto",
        integrations: {
          agents: { command: process.execPath, args: [SPAWNED_PROXIES.agents],
            env: { OMB_HARNESS_URL: "http://127.0.0.1:1", OMB_COMMS_TOKEN: "fixture-token", OMB_BOT_ID: "fixture" } },
          browser: { command: process.execPath, args: [SPAWNED_PROXIES.mcpRemote],
            env: { OMB_REMOTE_MCP_SERVER: JSON.stringify({ type: "http", url: browser.url }) } },
        },
      });
      expect(await recorder.until((event) => event.type === "turn.completed" && event.turnId === turnId)).toMatchObject({ ok: true });
      const text = recorder.events.filter((event) => event.type === "content.delta").map((event) => event.delta).join("");
      expect(text).toContain("agents:");
      expect(text).toContain("trigger");
      expect(text).toContain("trigger_info");
      // Copilot refuses functions in its reserved `browser` namespace, so the built-in browser server is renamed for it.
      expect(text).toContain("maus_browser: agent_browser_open");
      const launch = JSON.parse(readFileSync(join(scratch, "launch.json"), "utf8"));
      const path = launch.argv[launch.argv.indexOf("--additional-mcp-config") + 1].slice(1) as string;
      expect(Object.keys(JSON.parse(readFileSync(path, "utf8")).mcpServers).sort()).toEqual(["agents", "maus_browser"]);
    } finally { await browser.close(); }
  });

  it("keeps Copilot's MCP server names out of its reserved browser and computer namespaces", () => {
    expect(copilotServerNames(["agents", "browser", "computer", "data"])).toEqual(["agents", "maus_browser", "maus_computer", "data"]);
    expect(copilotServerNames(["browser", "maus_browser", "Computer"])).toEqual(["maus_browser_2", "maus_browser", "maus_Computer"]);
    expect(copilotServerNames(["agents", "my_browser", "computers"])).toEqual(["agents", "my_browser", "computers"]);
  });

  it("isolates native MCP configuration by thread and refreshes scoped tools and credentials on resume", async () => {
    const launches = join(scratch, "launches.txt");
    const { instance, recorder } = await create({ FAKE_ACP_MODE: "mcp-tools", FAKE_ACP_LAUNCH_COUNT_FILE: launches, OMB_COPILOT_CUSTOM_MCP: "1" });
    const agents = (token: string) => ({ agents: { command: process.execPath, args: [SPAWNED_PROXIES.agents],
      env: { OMB_HARNESS_URL: "http://127.0.0.1:1", OMB_COMMS_TOKEN: token, OMB_BOT_ID: "fixture" } } });
    const run = async (threadId: string, token: string, allow: string[], resumeCursor?: string) => {
      const { turnId } = await instance.adapter.sendTurn({
        threadId, text: "List tools", model: "auto", resumeCursor, integrations: agents(token), toolScope: { allow },
      });
      expect(await recorder.until((event) => event.type === "turn.completed" && event.turnId === turnId)).toMatchObject({ ok: true });
      const launch = JSON.parse(readFileSync(join(scratch, "launch.json"), "utf8"));
      const path = launch.argv[launch.argv.indexOf("--additional-mcp-config") + 1].slice(1) as string;
      const text = recorder.events.filter((event) => event.type === "content.delta").filter((event) => event.turnId === turnId)
        .map((event) => event.delta).join("");
      expect(JSON.stringify(launch.argv)).not.toContain(token);
      return { path, text, settings: JSON.parse(readFileSync(path, "utf8")) };
    };
    const first = await run("scoped-one", "first-token", ["native:*", "mcp:agents:list_bots"]);
    expect(first.text).toBe("agents: list_bots");
    expect(JSON.stringify(first.settings)).toContain("first-token");
    if (process.platform !== "win32") expect(statSync(first.path).mode & 0o777).toBe(0o600);
    const second = await run("scoped-two", "second-token", ["native:*", "mcp:agents:trigger_info"]);
    expect(second.text).toBe("agents: trigger_info");
    expect(second.path).not.toBe(first.path);
    expect(readFileSync(first.path, "utf8")).toContain("first-token");
    const resumed = await run("scoped-one", "refreshed-token", ["native:*", "mcp:agents:trigger_info"], "fake-acp-session");
    expect(resumed.path).toBe(first.path);
    expect(resumed.text).toBe("agents: trigger_info");
    expect(JSON.stringify(resumed.settings)).toContain("refreshed-token");
    expect(JSON.stringify(resumed.settings)).not.toContain("first-token");
    const before = Number(readFileSync(launches, "utf8"));
    const revoked = await run("scoped-one", "new-token", ["native:*"], "fake-acp-session");
    expect(revoked.path).toBe(first.path);
    expect(revoked.settings).toEqual({ mcpServers: {} });
    expect(revoked.text).toBe("No MCP servers configured.");
    expect(Number(readFileSync(launches, "utf8"))).toBe(before + 1);
    expect(JSON.parse(readFileSync(join(scratch, "launch.json.mcp.json"), "utf8"))).toEqual([]);
    await instance.dispose();
    expect(existsSync(first.path)).toBe(false);
    expect(existsSync(second.path)).toBe(false);
  });

  it("does not reuse a conversation's native MCP servers for memory upkeep", async () => {
    const { instance, recorder } = await create({ FAKE_ACP_TEXT_REPLY: "memory fixture", OMB_COPILOT_CUSTOM_MCP: "1" });
    const { turnId } = await instance.adapter.sendTurn({
      threadId: "copilot-memory", text: "hello",
      integrations: { agents: { command: "must-not-run", args: [], env: { TOKEN: "conversation-token" } } },
    });
    await recorder.until((event) => event.type === "turn.completed" && event.turnId === turnId);
    expect(await instance.generateMemoryText!("summarize the fixture")).toBe("memory fixture");
    const launch = JSON.parse(readFileSync(join(scratch, "launch.json"), "utf8"));
    const path = launch.argv[launch.argv.indexOf("--additional-mcp-config") + 1].slice(1) as string;
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ mcpServers: {} });
  });

  it("runs Auto when the session leaves the model currentValue unset, then still confirms an explicit model", async () => {
    const { instance, recorder } = await create({ FAKE_ACP_OMIT_MODEL_VALUE: "auto" });
    for (const model of ["auto", "claude-haiku-4.5"]) {
      const { turnId } = await instance.adapter.sendTurn({ threadId: "copilot-auto", text: `on ${model}`, model, approvalMode: "ask" });
      await recorder.until((event) => event.type === "turn.completed" && event.turnId === turnId);
    }
    expect(prompts().map((entry) => entry.model)).toEqual(["auto", "claude-haiku-4.5"]);
    expect(recorder.events.some((event) => event.type === "runtime.error")).toBe(false);
  });

  it("switches models between turns of one conversation", async () => {
    const { instance, recorder } = await create();
    for (const model of ["gpt-5.6-luna", "claude-haiku-4.5"]) {
      const { turnId } = await instance.adapter.sendTurn({ threadId: "copilot-switch", text: `on ${model}`, model, approvalMode: "ask" });
      await recorder.until((event) => event.type === "turn.completed" && event.turnId === turnId);
    }
    expect(prompts().map((entry) => entry.model)).toEqual(["gpt-5.6-luna", "claude-haiku-4.5"]);
  });

  it("falls back to Auto, with a notice, when the plan no longer offers the saved model", async () => {
    const { instance, recorder } = await create();
    const { turnId } = await instance.adapter.sendTurn({ threadId: "copilot-gone", text: "hello", model: "retired-model", approvalMode: "ask" });
    await recorder.until((event) => event.type === "turn.completed" && event.turnId === turnId);
    expect(prompts().at(-1)).toMatchObject({ model: "auto" });
    expect(recorder.events.some((event) => event.type === "runtime.notice" && /no longer offers retired-model/.test(String((event as { message?: unknown }).message)))).toBe(true);
  });

  it("reports a missing login as a sign-in step, not a raw RPC error", async () => {
    const { instance, recorder } = await create({ FAKE_ACP_MODE: "auth-required" });
    await instance.adapter.sendTurn({ threadId: "copilot-signed-out", text: "hello", model: "auto", approvalMode: "ask" }).catch(() => undefined);
    const error = await recorder.until((event) => event.type === "runtime.error");
    expect(String((error as { message?: unknown }).message)).toContain("copilot login");
    expect(existsSync(join(scratch, "launch.json.prompts.jsonl"))).toBe(false);
  });
});

describe("GitHub Copilot bots, each its own CLI", () => {
  let scratch: string;
  let instance: ProviderInstance | undefined;
  let recorder: EventRecorder | undefined;
  const host = () => join(homedir(), ".copilot");

  beforeEach(() => {
    ensureDirs();
    scratch = mkdtempSync(join(tmpdir(), "omb-copilot-bots-"));
  });
  afterEach(async () => {
    recorder?.stop();
    await instance?.dispose();
    instance = undefined;
    recorder = undefined;
    rmSync(host(), { recursive: true, force: true });
    rmSync(copilotHomesRoot(), { recursive: true, force: true });
    await removeTempDir(scratch);
  });

  async function create(environment: Record<string, string> = {}) {
    instance = await CopilotAgentDriver.create({
      instanceId: `copilot-bots-${Math.random().toString(36).slice(2)}`, displayName: "GitHub Copilot", enabled: true,
      environment: { FAKE_ACP_MODELS: MODELS, FAKE_ACP_DUMP: join(scratch, "launch.json"),
        FAKE_ACP_LAUNCH_COUNT_FILE: join(scratch, "launches.txt"), FAKE_ACP_RPC_APPEND_FILE: join(scratch, "rpc.jsonl"), ...NO_TOKENS, ...environment },
      config: { cli: FAKE_CLI, fullAuto: false },
    });
    recorder = recordEvents(instance.adapter);
    return { instance, recorder };
  }
  const launch = () => JSON.parse(readFileSync(join(scratch, "launch.json"), "utf8")) as { argv: string[]; env: Record<string, string>; pid: number };
  const launches = () => Number(readFileSync(join(scratch, "launches.txt"), "utf8"));
  const turn = async (botId: string | undefined, threadId: string, text = "hello") => {
    const { turnId } = await instance!.adapter.sendTurn({ threadId, ...(botId ? { botId } : {}), text, model: "auto", approvalMode: "ask" });
    expect(await recorder!.until((event) => event.type === "turn.completed" && event.turnId === turnId)).toMatchObject({ ok: true });
    return launch();
  };
  const botHome = (botId: string) => join(copilotHomesRoot(), "local", botId);

  it("runs each bot of a room in its own warm process and Copilot home, with no restart when the speaker changes", async () => {
    await create();
    const coder = await turn("coder", "room-1");
    const reviewer = await turn("reviewer", "room-1");
    expect(coder.env.COPILOT_HOME).toBe(botHome("coder"));
    expect(reviewer.env.COPILOT_HOME).toBe(botHome("reviewer"));
    expect(reviewer.pid).not.toBe(coder.pid);
    if (process.platform !== "win32") expect(statSync(botHome("coder")).mode & 0o777).toBe(0o700);
    await turn("coder", "room-1", "again");
    await turn("reviewer", "room-1", "again");
    expect(launches()).toBe(2);
    const sessions = readFileSync(join(scratch, "rpc.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line))
      .filter((entry) => entry.method === "session/new");
    expect(new Set(sessions.map((entry) => entry.pid))).toEqual(new Set([coder.pid, reviewer.pid]));
    expect(sessions).toHaveLength(2);
  });

  it("answers each permission card through the bot that asked, whichever bot used the room last", async () => {
    const answer = join(scratch, "permission.txt");
    await create({ FAKE_ACP_MODE: "permission", FAKE_ACP_PERMISSION_ANSWER: answer });
    const ask = async (botId: string) => {
      const { turnId } = await instance!.adapter.sendTurn({ threadId: "room-2", botId, text: "edit", model: "auto", approvalMode: "ask" });
      const opened = await recorder!.until((event) => event.type === "request.opened" && event.turnId === turnId);
      return { turnId, requestId: opened.requestId!, pid: launch().pid };
    };
    const coder = await ask("coder");
    const reviewer = await ask("reviewer");
    expect(reviewer.pid).not.toBe(coder.pid);
    expect(instance!.adapter.enginePid?.("room-2")).toBe(reviewer.pid);
    expect(await instance!.adapter.respondToRequest("room-2", "no-such-request", { behavior: "deny" })).toBe("unavailable");
    expect(await instance!.adapter.respondToRequest("room-2", coder.requestId, { behavior: "deny" })).toBe("rejected");
    await recorder!.until((event) => event.type === "turn.completed" && event.turnId === coder.turnId);
    expect(instance!.adapter.hasSession("room-2")).toBe(true);
    await instance!.adapter.interruptTurn("room-2", reviewer.turnId);
    await recorder!.until((event) => event.type === "turn.completed" && event.turnId === reviewer.turnId);
    expect(instance!.adapter.hasSession("room-2")).toBe(false);
    expect(readFileSync(answer, "utf8")).toBe("reject");
  });

  it("gives every bot the terminal's sign-in and settings, never its sessions, logs or history", async () => {
    mkdirSync(join(host(), "skills", "review"), { recursive: true });
    mkdirSync(join(host(), "session-state", "person-session"), { recursive: true });
    mkdirSync(join(host(), "logs"), { recursive: true });
    for (const file of ["config.json", "mcp-config.json", "hosts.json", "apps.json", "lsp-config.json", "instructions.md", "history-session-state.json", "command-history-state.json", "process.lock"]) {
      writeFileSync(join(host(), file), "{}");
    }
    await create();
    const home = (await turn("coder", "room-4")).env.COPILOT_HOME;
    const linked = (name: string) => { try { return lstatSync(join(home, name)).isSymbolicLink() ? readlinkSync(join(home, name)) : "copy"; } catch { return null; } };
    for (const name of ["config.json", "mcp-config.json", "hosts.json", "apps.json", "lsp-config.json", "instructions.md", "skills"]) {
      expect([join(host(), name), "copy"], name).toContain(linked(name));
    }
    for (const name of ["session-state", "logs", "history-session-state.json", "command-history-state.json", "process.lock"]) {
      expect(lstatSync(join(home, name), { throwIfNoEntry: false })?.isSymbolicLink() ?? false, name).toBe(false);
    }
    expect(existsSync(join(home, "session-state", "person-session"))).toBe(false);
    expect(copilotHomeLinks(home)).toContain(join(host(), "config.json"));
  });

  it("reads the catalog once in its own home and gives it to every bot without another discovery", async () => {
    await create();
    await instance!.refreshModels!();
    expect(launch().env.COPILOT_HOME).toBe(join(copilotHomesRoot(), "local", "_catalog"));
    expect(instance!.models.options.map((option) => option.id)).toEqual(["claude-haiku-4.5", "auto", "gpt-5.6-luna"]);
    await turn("coder", "room-5");
    await turn("reviewer", "room-5");
    const initializes = readFileSync(join(scratch, "rpc.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line))
      .filter((entry) => entry.method === "initialize");
    expect(initializes).toHaveLength(3);
    expect(launches()).toBe(3);
  });

  it("keeps a Copilot home the engine sets itself", async () => {
    const own = join(scratch, "own-home");
    await create({ COPILOT_HOME: own });
    expect((await turn("coder", "room-6")).env.COPILOT_HOME).toBe(own);
    expect(existsSync(botHome("coder"))).toBe(false);
  });

  it("mounts OpenMausBot's own MCP servers only on request, each bot of a room in its own config file", async () => {
    const plain = await create();
    expect(plain.instance.adapter.capabilities.agentsMcp).toBe(false);
    expect(plain.instance.adapter.capabilities.browserMcp).toBe(false);
    await plain.instance.dispose();
    const { instance: opted } = await create({ OMB_COPILOT_CUSTOM_MCP: "1" });
    expect(opted.adapter.capabilities.agentsMcp).toBe(true);
    const config = (argv: string[]) => argv[argv.indexOf("--additional-mcp-config") + 1].slice(1);
    const coder = config((await turn("coder", "room-7")).argv);
    const reviewer = config((await turn("reviewer", "room-7")).argv);
    expect(coder).not.toBe(reviewer);
    expect(coder.endsWith(`${createHash("sha256").update("coder\0room-7").digest("hex")}.json`)).toBe(true);
    expect(launch().env).not.toHaveProperty("OMB_COPILOT_CUSTOM_MCP");
    expect(launch().argv).not.toContain("--disable-builtin-mcps");
  });

  it("keeps the MCP warnings Copilot streams ahead of a reply out of the reply, and logs them instead", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const banner = "⚠ MCP server \"drawio\" failed to connect: fetch failed";
    const prose = "MCP servers are small programs.\n\nFailed to connect to MCP server drawio is what your log said.";
    const script = join(scratch, "script.json");
    writeFileSync(script, JSON.stringify({
      "one-chunk": [{ say: `${banner}\n\nHello from Copilot.` }],
      "many-chunks": [{ say: banner }, { say: "\n\n" }, { say: "Hello " }, { say: "from Copilot." }],
      "about-mcp": [{ say: prose }],
    }));
    await create({ FAKE_STREAM_SCRIPT: script, FAKE_STREAM_CADENCE: "1000:1" });
    const reply = async (text: string) => {
      const { turnId } = await instance!.adapter.sendTurn({ threadId: "room-banner", botId: "coder", text, model: "auto", approvalMode: "ask" });
      expect(await recorder!.until((event) => event.type === "turn.completed" && event.turnId === turnId)).toMatchObject({ ok: true });
      const mine = recorder!.events.filter((event) => event.turnId === turnId);
      return {
        streamed: mine.flatMap((event) => event.type === "content.delta" && event.streamKind === "assistant_text" ? [event.delta] : []).join(""),
        bubble: mine.flatMap((event) => event.type === "item.completed" && event.itemType === "assistant_text" ? [event.text] : []),
      };
    };
    try {
      expect(await reply("one-chunk")).toEqual({ streamed: "Hello from Copilot.", bubble: ["Hello from Copilot."] });
      expect(await reply("many-chunks")).toEqual({ streamed: "Hello from Copilot.", bubble: ["Hello from Copilot."] });
      expect(await reply("about-mcp")).toEqual({ streamed: prose, bubble: [prose] });
      expect(warn.mock.calls.filter(([message]) => String(message).includes(banner))).toHaveLength(2);
    } finally {
      warn.mockRestore();
    }
  });

  it("stops a deleted bot's warm process before its home goes, leaving other bots' running", async () => {
    await create();
    const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
    const coder = await turn("coder", "room-9");
    const reviewer = await turn("reviewer", "room-10");
    await instance!.forgetBot!("coder");
    await vi.waitFor(() => expect(alive(coder.pid)).toBe(false), { timeout: 10_000 });
    expect(alive(reviewer.pid)).toBe(true);
    await removeCopilotBotHome("coder");
    expect(existsSync(botHome("coder"))).toBe(false);
    expect(existsSync(botHome("reviewer"))).toBe(true);
    expect((await turn("reviewer", "room-10", "again")).pid).toBe(reviewer.pid);
    expect(launches()).toBe(2);
    await instance!.forgetBot!("never-ran");
    expect((await turn("coder", "room-9", "back")).pid).not.toBe(coder.pid);
    expect(launches()).toBe(3);
  });

  it("names the Copilot home each bot's CLI runs in, per audience", async () => {
    await create();
    expect((await turn("coder", "room-11")).env.COPILOT_HOME).toBe(copilotBotHomePath("coder"));
    expect(copilotBotHomePath("coder")).toBe(botHome("coder"));
    expect(copilotBotHomePath("coder", "team-a")).toBe(join(copilotHomesRoot(), "team-a", "coder"));
    expect(copilotBotHomePath("../escape")).not.toContain("..");
  });

  it("reports each bot's own process, and none once it is stopped", async () => {
    await create();
    expect(instance!.botProcess!("coder")).toEqual({ running: false, pid: null });
    const coder = await turn("coder", "room-12");
    const reviewer = await turn("reviewer", "room-13");
    expect(instance!.botProcess!("coder")).toEqual({ running: true, pid: coder.pid });
    expect(instance!.botProcess!("reviewer")).toEqual({ running: true, pid: reviewer.pid });
    await instance!.forgetBot!("coder");
    expect(instance!.botProcess!("coder")).toEqual({ running: false, pid: null });
    expect(instance!.botProcess!("reviewer").pid).toBe(reviewer.pid);
  });

  it("gives the shell the hand-off command and its turn's bearer without any MCP server, keeping the process warm", async () => {
    const { instance: plain } = await create();
    expect(plain.adapter.capabilities.shellHandoff).toBe(true);
    const shellHandoff = { url: "http://127.0.0.1:8799", token: "bearer-1" };
    const handOff = async (threadId: string, text: string) => {
      const { turnId } = await plain.adapter.sendTurn({ threadId, botId: "coder", text, model: "auto", approvalMode: "ask", integrations: { shellHandoff } });
      expect(await recorder!.until((event) => event.type === "turn.completed" && event.turnId === turnId)).toMatchObject({ ok: true });
      return launch();
    };
    const first = await handOff("room-14", "hello");
    expect(first.env).toMatchObject({
      OMB_HARNESS_URL: "http://127.0.0.1:8799", OMB_COMMS_TOKEN: "bearer-1", OMB_BOT_ID: "coder", OMB_THREAD_ID: "room-14", OMB_HANDOFF_BIN: HANDOFF_CLI,
    });
    expect(existsSync(HANDOFF_CLI)).toBe(true);
    expect(first.argv).not.toContain("--additional-mcp-config");
    expect((await handOff("room-14", "again")).pid).toBe(first.pid);
    expect(launches()).toBe(1);
    const other = await turn("reviewer", "room-15");
    expect(other.env).not.toHaveProperty("OMB_COMMS_TOKEN");
    expect(other.env).not.toHaveProperty("OMB_HANDOFF_BIN");
    await plain.dispose();
    const { instance: opted } = await create({ OMB_COPILOT_CUSTOM_MCP: "1" });
    expect(opted.adapter.capabilities.shellHandoff).toBeFalsy();
  });

  it("stops and disposes every bot's process, and refuses turns afterwards", async () => {
    await create();
    await turn("coder", "room-8");
    await turn("reviewer", "room-8");
    await instance!.adapter.stopAll();
    await instance!.dispose();
    await expect(instance!.adapter.sendTurn({ threadId: "room-8", botId: "coder", text: "late" })).rejects.toThrow(/shutting down/);
    instance = undefined;
  });
});

describe("a bot's Copilot home", () => {
  let scratch: string;
  beforeEach(() => { scratch = mkdtempSync(join(tmpdir(), "omb-copilot-home-")); });
  afterEach(async () => { await removeTempDir(scratch); });

  it("carries the login and settings, not what each process keeps", () => {
    for (const name of ["config.json", "mcp-config.json", "hosts.json", "apps.json", "skills", "agents", "instructions", "copilot-instructions.md"]) expect(carriedFromHost(name), name).toBe(true);
    for (const name of ["session-state", "logs", "cache", "tmp", "history", "history-session-state.json", "command-history-state.json", "config.json.lock"]) expect(carriedFromHost(name), name).toBe(false);
  });

  it("drops a link to an entry the host no longer has and keeps a bot's newer copy of a setting", () => {
    const host = join(scratch, "host"), home = join(scratch, "bot");
    mkdirSync(host);
    writeFileSync(join(host, "config.json"), "host");
    writeFileSync(join(host, "apps.json"), "{}");
    prepareCopilotHome(home, host);
    expect(readFileSync(join(home, "apps.json"), "utf8")).toBe("{}");
    rmSync(join(host, "apps.json"));
    rmSync(join(home, "config.json"));
    writeFileSync(join(home, "config.json"), "bot");
    const later = new Date(Date.now() + 60_000);
    utimesSync(join(home, "config.json"), later, later);
    prepareCopilotHome(home, host);
    expect(lstatSync(join(home, "apps.json"), { throwIfNoEntry: false })).toBeUndefined();
    expect(readFileSync(join(home, "config.json"), "utf8")).toBe("bot");
    const earlier = new Date(Date.now() - 60_000);
    utimesSync(join(home, "config.json"), earlier, earlier);
    prepareCopilotHome(home, host);
    expect(readFileSync(join(home, "config.json"), "utf8")).toBe("host");
  });

  it("is removed with its bot, in every audience, and the person's own files stay", async () => {
    const host = join(scratch, "host");
    mkdirSync(host);
    writeFileSync(join(host, "config.json"), "host");
    const root = copilotHomesRoot(scratch);
    for (const audience of ["local", "team"]) prepareCopilotHome(join(root, audience, "coder"), host);
    prepareCopilotHome(join(root, "local", "reviewer"), host);
    await removeCopilotBotHome("coder", scratch);
    expect([existsSync(join(root, "local", "coder")), existsSync(join(root, "team", "coder"))]).toEqual([false, false]);
    expect(existsSync(join(root, "local", "reviewer", "config.json"))).toBe(true);
    expect(readFileSync(join(host, "config.json"), "utf8")).toBe("host");
    expect(copilotHomesRoot()).toBe(join(DATA_DIR, "engine-homes", "copilot"));
  });
});
