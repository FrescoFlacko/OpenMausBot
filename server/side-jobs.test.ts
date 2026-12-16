import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DATA_DIR, loadConfig, parseConfigPatch, saveConfig } from "./config.ts";
import type { TextGenerationOptions } from "./contracts.ts";
import { createMemoryUpkeep, NO_TEXT_ENGINE, type UpkeepBot } from "./memory-upkeep.ts";
import { closeMessageDb } from "./message-db.ts";
import { createJobSlots } from "./job-slots.ts";
import { createSideJobs, type SideJobBot, type SideJobInstance, type SideJobsDeps } from "./side-jobs.ts";
import { WORKSPACES_DIR } from "./workspace.ts";

type Booked = { row: Parameters<SideJobsDeps["book"]>[0]; tokensReported: boolean; notificationThreadId: string };
type Call = { prompt: string; options?: TextGenerationOptions };

const NO_MODELS: SideJobInstance["models"] = { default: "", options: [] };

/** An engine with a one-off text call (Claude, an API model), reporting
 * usage the way those drivers do. */
function textEngine(instanceId: string, driverKind: string, reply: (prompt: string) => Promise<string> | string = () => `${instanceId} wrote this`,
  models: SideJobInstance["models"] = NO_MODELS) {
  const calls: Call[] = [];
  const instance: SideJobInstance = {
    instanceId,
    driverKind,
    enabled: true,
    models,
    adapter: { capabilities: { agentsMcp: true } },
    generateText: async (prompt, options) => {
      calls.push({ prompt, options });
      const text = await reply(prompt);
      options?.onUsage?.({ model: options.model ?? `${instanceId}-small`, input: 120, output: 30, costUsd: 0.002 });
      return text;
    },
  };
  return { instance, calls };
}

/** Pi or Muse Code: turns only, no one-off text call of any kind. */
const turnsOnly = (instanceId: string, driverKind: string, agentsMcp = true): SideJobInstance =>
  ({ instanceId, driverKind, enabled: true, models: NO_MODELS, adapter: { capabilities: { agentsMcp } } });

/** Codex or an ACP engine: its only one-off call is the background one,
 * a whole agent process per call. */
function backgroundEngine(instanceId: string, driverKind: string) {
  const calls: Call[] = [];
  const instance: SideJobInstance = {
    instanceId,
    driverKind,
    enabled: true,
    models: NO_MODELS,
    adapter: { capabilities: { agentsMcp: true } },
    generateMemoryText: async (prompt, options) => {
      calls.push({ prompt, options });
      options?.onUsage?.({ model: `${instanceId}-own`, input: 40, output: 10 });
      return `${instanceId}'s own engine wrote this`;
    },
  };
  return { instance, calls };
}

const bot = (id: string, instanceId: string): SideJobBot => ({ id, name: `Bot ${id}`, threadId: `main-${id}`, modelSelection: { instanceId } });

function setup(options: { modelAllowed?: SideJobsDeps["modelAllowed"]; smallModels?: SideJobsDeps["smallModels"]; slots?: SideJobsDeps["slots"] } = {}) {
  const claude = textEngine("claude", "claudeAgent");
  const openrouter = textEngine("openrouter", "openai-compat");
  const acp = backgroundEngine("grok", "grokBuild");
  const codex = backgroundEngine("codex", "codex");
  const state = {
    instances: new Map<string, SideJobInstance>([
      ["claude", claude.instance],
      ["openrouter", openrouter.instance],
      ["grok", acp.instance],
      ["codex", codex.instance],
      ["pi", turnsOnly("pi", "piAgent")],
      ["muse", turnsOnly("muse", "museCode")],
    ]),
    bots: new Map<string, SideJobBot>(["claude", "openrouter", "grok", "codex", "pi", "muse"].map((id) => [id, bot(id, id)])),
    refused: new Set<string>(),
    overBudget: false,
    cappedBots: new Set<string>(),
    booked: [] as Booked[],
    logs: [] as string[],
  };
  const jobs = createSideJobs({
    bot: (id) => state.bots.get(id),
    instance: (id) => state.instances.get(id) ?? null,
    refusal: (instance) => (state.refused.has(instance.instanceId) ? "the organisation does not allow this engine" : undefined),
    ...(options.modelAllowed ? { modelAllowed: options.modelAllowed } : {}),
    smallModels: options.smallModels ?? { refused: () => new Set(), remember: () => {} },
    assertWithinBudget: (botId) => {
      if (state.overBudget) throw new Error("this workspace has reached its monthly spend limit");
      if (botId && state.cappedBots.has(botId)) throw new Error("this bot has reached its usage cap");
    },
    book: (row, tokensReported, notificationThreadId) => state.booked.push({ row, tokensReported, notificationThreadId }),
    log: (line) => state.logs.push(line),
    ...(options.slots ? { slots: options.slots } : {}),
  });
  return { jobs, state, claude, openrouter, acp, codex };
}

describe("thread-title settings", () => {
  const file = join(DATA_DIR, "config.json");
  beforeEach(() => {
    mkdirSync(DATA_DIR, { recursive: true });
    rmSync(file, { force: true });
  });
  afterEach(() => rmSync(file, { force: true }));

  it("merges partial thread-title settings and can explicitly clear the selected model", () => {
    const model = { instanceId: "openrouter", model: "vendor/title-model" };
    saveConfig(parseConfigPatch({ threadTitles: { model } }));
    saveConfig(parseConfigPatch({ threadTitles: { followUp: true } }));
    expect(loadConfig().threadTitles).toEqual({ model, followUp: true });
    saveConfig(parseConfigPatch({ threadTitles: { model: null } }));
    expect(loadConfig().threadTitles).toEqual({ model: null, followUp: true });
    expect(() => parseConfigPatch({ threadTitles: { model: { ...model, model: "--print" } } })).toThrow();
  });
});

describe("the setup card's answers", () => {
  const catalog: SideJobInstance["models"] = { default: "x-large", options: [{ id: "x-large", label: "X large" }, { id: "x-mini", label: "X mini" }] };
  function card(options: { quickModelsUsable?: boolean; modelAllowed?: SideJobsDeps["modelAllowed"]; reply?: () => string } = {}) {
    const remembered: string[] = [];
    const booked: Booked[] = [];
    const api = textEngine("api", "openai-compat", options.reply, catalog);
    const claude = textEngine("claude", "claudeAgent", undefined, catalog);
    const own: SideJobInstance = options.quickModelsUsable === undefined ? api.instance : { ...api.instance, quickModelsUsable: () => options.quickModelsUsable! };
    const instances = new Map<string, SideJobInstance>([["api", own], ["claude", claude.instance], ["pi", turnsOnly("pi", "piAgent")]]);
    const jobs = createSideJobs({
      bot: (id) => ({ ...bot(id, id), modelSelection: { instanceId: id, model: id === "api" ? "x-large" : undefined } }),
      instance: (id) => instances.get(id) ?? null,
      refusal: () => undefined,
      ...(options.modelAllowed ? { modelAllowed: options.modelAllowed } : {}),
      smallModels: { refused: () => new Set(), remember: (_instance, model) => remembered.push(model) },
      assertWithinBudget: () => {},
      book: (row, tokensReported, notificationThreadId) => booked.push({ row, tokensReported, notificationThreadId }),
    });
    return { jobs, api, claude, remembered, booked };
  }

  it("use the engine's fastest model", async () => {
    const { jobs, api } = card();
    await jobs.text("setup-suggestions", "api")!.generateText("p");
    expect(api.calls[0]!.options?.model).toBe("x-mini");
  });

  it("name no model where the sign-in refuses small ones or the workspace has not assigned it", async () => {
    for (const options of [{ quickModelsUsable: false }, { modelAllowed: () => false }]) {
      const { jobs, api } = card(options);
      await jobs.text("setup-suggestions", "api")!.generateText("p");
      expect(api.calls[0]!.options?.model, JSON.stringify(options)).toBeUndefined();
    }
  });

  it("remember a refused fast model, so the next card skips it", async () => {
    const { jobs, remembered } = card({ reply: () => { throw new Error("400 invalid_request_error: model x-mini is not available"); } });
    await expect(jobs.text("setup-suggestions", "api")!.generateText("p")).rejects.toThrow("x-mini");
    expect(remembered).toEqual(["x-mini"]);
  });
});

describe("who writes a thread title", () => {
  const titleModel = { instanceId: "openrouter", model: "vendor/title-model" };

  it("uses the configured provider and model with usage, without acquiring a second slot", async () => {
    const slots = createJobSlots(1);
    const run = vi.spyOn(slots, "run");
    const { jobs, state, claude, openrouter } = setup({ slots });
    const writer = jobs.text("thread-title", "claude", { titleModel, threadId: "private-chat" });
    const signal = new AbortController().signal;
    expect(await writer!.generateText("title prompt", { signal, maxOutputTokens: 512 })).toBe("openrouter wrote this");
    expect(openrouter.calls[0]?.options).toMatchObject({ model: titleModel.model, signal, maxOutputTokens: 512, finalTextOnly: true });
    expect(state.booked[0]?.row).toMatchObject({ instanceId: "openrouter", model: titleModel.model, threadId: "private-chat" });
    expect(claude.calls).toEqual([]);
    expect(run).not.toHaveBeenCalled();
    state.cappedBots.add("claude");
    await expect(writer!.generateText("another title")).rejects.toThrow("this bot has reached its usage cap");
    state.overBudget = true;
    await expect(writer!.generateText("another title")).rejects.toThrow("monthly spend limit");
    expect(openrouter.calls).toHaveLength(1);
  });

  it("keeps restricted titles on the conversation's model and forbids helper fallback", async () => {
    const { jobs, claude, openrouter } = setup();
    const modelSelection = { instanceId: "claude", model: "conversation-sonnet" };
    await jobs.text("thread-title", "claude", { titleModel, ownOnly: true, modelSelection })!.generateText("own title");
    expect(claude.calls[0]?.options?.model).toBe(modelSelection.model);
    expect(jobs.text("thread-title", "codex", { titleModel, ownOnly: true })).toBeNull();
    expect(openrouter.calls).toEqual([]);
  });

  it("keeps unavailable, policy-refused and unassigned selections from using another model", () => {
    const modelSelection = { instanceId: "claude", model: "company-haiku" };
    const { jobs, state } = setup({ modelAllowed: ({ model }) => [modelSelection.model, titleModel.model].includes(model) });
    expect(jobs.text("thread-title", "claude", { modelSelection, titleModel })).toBeTruthy();
    expect(jobs.text("thread-title", "claude", { modelSelection, titleModel: { instanceId: "codex", model: titleModel.model } })).toBeNull();
    expect(jobs.text("thread-title", "claude", { modelSelection, titleModel: { ...titleModel, model: "unassigned" } })).toBeNull();
    state.refused.add("openrouter");
    expect(jobs.text("thread-title", "claude", { modelSelection, titleModel })).toBeNull();
  });
});

describe("who writes a small job", () => {
  it("is the bot's own engine whenever it can: the helper is never called", async () => {
    const { jobs, state, claude, openrouter } = setup();
    for (const job of ["compaction", "memory", "skill-review", "setup-suggestions"] as const) {
      const text = jobs.text(job, "claude");
      expect(text?.via, job).toBe("engine");
      expect(await text!.generateText(`${job} prompt`)).toBe("claude wrote this");
    }
    expect(claude.calls.map((call) => call.prompt)).toEqual(["compaction prompt", "memory prompt", "skill-review prompt", "setup-suggestions prompt"]);
    expect(openrouter.calls).toEqual([]);
    expect(state.booked.every((entry) => entry.row.instanceId === "claude")).toBe(true);
  });

  it("is nobody when no helper is set: the job keeps the fallback it has today", () => {
    const { jobs, state } = setup();
    for (const job of ["compaction", "memory", "skill-review", "setup-suggestions"] as const) {
      expect(jobs.text(job, "pi"), job).toBeNull();
      expect(jobs.text(job, "muse"), job).toBeNull();
    }
    expect(state.logs).toEqual([]);
  });

  it("uses the engine a conversation is running on for its summary, when that is not the bot's default", async () => {
    const { jobs, state, claude, openrouter } = setup();
    // the bot's default is Pi, this conversation runs on Claude
    const own = jobs.text("compaction", "pi", { instance: state.instances.get("claude")! });
    expect(own?.via).toBe("engine");
    await own!.generateText("summary");
    expect(claude.calls).toHaveLength(1);
    expect(openrouter.calls).toEqual([]);
  });
});

describe("the small model a bot's own engine writes on", () => {
  const refusals = () => {
    const refused = new Map<string, Set<string>>();
    return {
      refused: (instanceId: string): ReadonlySet<string> => refused.get(instanceId) ?? new Set(),
      remember: (instanceId: string, model: string) => { refused.set(instanceId, new Set([...refused.get(instanceId) ?? [], model])); },
    };
  };

  it("comes with the bot's own model and the small models its engine refused, read at every call", async () => {
    const smallModels = refusals();
    const { jobs, state, codex } = setup({ smallModels });
    state.bots.set("codex", { ...bot("codex", "codex"), modelSelection: { instanceId: "codex", model: "gpt-6-astra" } });
    const memory = jobs.text("memory", "codex")!;
    await memory.generateText("first");
    codex.calls[0]!.options!.fallback!.onRefused("gpt-5.4-mini");
    await memory.generateText("second");
    expect(codex.calls.map((call) => call.options?.fallback)).toEqual([
      expect.objectContaining({ model: "gpt-6-astra", refused: new Set() }),
      expect.objectContaining({ model: "gpt-6-astra", refused: new Set(["gpt-5.4-mini"]) }),
    ]);
    expect(smallModels.refused("codex")).toEqual(new Set(["gpt-5.4-mini"]));
    expect(state.logs).toContain("small model gpt-5.4-mini refused on codex: background text runs on the bot's own model");
  });
});

describe("what a background call is booked as", () => {

  it("leaves the bot's own background calls booked as they were, and its own summary unbooked", async () => {
    const { jobs, state } = setup();
    await jobs.text("memory", "claude")!.generateText("p");
    await jobs.text("skill-review", "claude")!.generateText("p");
    await jobs.text("compaction", "claude")!.generateText("p");
    await jobs.text("memory", "codex")!.generateText("p");
    expect(state.booked.map((entry) => entry.row)).toEqual([
      expect.objectContaining({ botId: "claude", instanceId: "claude", driverKind: "claudeAgent", threadId: expect.stringMatching(/^memory-/), trigger: { kind: "bot", botId: "claude" } }),
      expect.objectContaining({ botId: "claude", instanceId: "claude", threadId: expect.stringMatching(/^skill-review-/), trigger: { kind: "bot", botId: "claude" } }),
      expect.objectContaining({ botId: "codex", instanceId: "codex", driverKind: "codex", model: "codex-own", threadId: expect.stringMatching(/^memory-/), trigger: { kind: "bot", botId: "codex" } }),
    ]);
  });
});

describe("without a helper", () => {
  it("never takes over from a bot whose own engine is missing or disallowed", () => {
    const { jobs, state } = setup();
    state.refused.add("muse");
    state.refused.add("codex");
    state.instances.delete("pi");
    for (const job of ["compaction", "memory", "skill-review", "setup-suggestions"] as const) {
      expect(jobs.text(job, "muse"), job).toBeNull();
      expect(jobs.text(job, "codex"), job).toBeNull();
      expect(jobs.text(job, "pi"), job).toBeNull();
      expect(jobs.text(job, "no-such-bot"), job).toBeNull();
    }
  });

  it("leaves a bot's own engine writing when the bot is switched to never use the helper", async () => {
    const { jobs, state, claude, codex, openrouter } = setup();
    state.bots.set("claude", { ...bot("claude", "claude"), helperModel: false });
    state.bots.set("codex", { ...bot("codex", "codex"), helperModel: false });
    for (const job of ["compaction", "memory", "skill-review", "setup-suggestions"] as const) expect(jobs.text(job, "claude")?.via, job).toBe("engine");
    await jobs.text("memory", "claude")!.generateText("p");
    await jobs.text("memory", "codex")!.generateText("p");
    expect(claude.calls).toHaveLength(1);
    expect(codex.calls).toHaveLength(1);
    expect(openrouter.calls).toEqual([]);
  });
});

// server/memory-upkeep.test.ts drives upkeep with a scripted engine; here the
// engine is whatever the resolver hands it, as server/index.ts wires it.
describe("memory upkeep through the resolver", () => {
  const BOT: UpkeepBot = { id: "pi", name: "Bot pi" };
  const turns = [{ person: "I'm vegetarian", bot: "Noted." }];

  beforeEach(() => {
    closeMessageDb();
    rmSync(DATA_DIR, { recursive: true, force: true });
    rmSync(WORKSPACES_DIR, { recursive: true, force: true });
  });

  const upkeep = (jobs: ReturnType<typeof setup>["jobs"]) => createMemoryUpkeep({
    bots: () => [BOT],
    bot: (id) => (id === BOT.id ? BOT : undefined),
    engine: (botId) => jobs.text("memory", botId),
    busy: () => false,
    addToAboutMe: () => 0,
    sourceLabel: () => 'chat "Plans"',
    quietMs: () => 60_000,
    tidyHour: () => 3,
    now: () => new Date(2026, 8, 25, 10, 0),
  });

  it("captures nothing for an engine with no text call, and says the engine cannot", async () => {
    const service = upkeep(setup().jobs);
    expect(service.status(BOT.id).modelSteps).toBe(false);
    expect(await service.capture({ botId: BOT.id, threadId: "t1", turns })).toMatchObject({ added: 0, note: NO_TEXT_ENGINE });
    expect(await service.tidy(BOT.id)).toMatchObject({ contradictionsChecked: false, note: NO_TEXT_ENGINE });
  });

  it("captures nothing for a bot switched to never use a helper: the same answer", async () => {
    const { jobs, state, claude } = setup();
    state.bots.set(BOT.id, { ...bot(BOT.id, "pi"), helperModel: false });
    const service = upkeep(jobs);
    expect(service.status(BOT.id).modelSteps).toBe(false);
    expect(await service.capture({ botId: BOT.id, threadId: "t1", turns })).toMatchObject({ added: 0, note: NO_TEXT_ENGINE });
    expect(await service.tidy(BOT.id)).toMatchObject({ contradictionsChecked: false, note: NO_TEXT_ENGINE });
    expect(claude.calls).toEqual([]);
  });
});

describe("background engine calls across bots", () => {
  it("run a few at once, while the ones a turn or a person waits on start at once", async () => {
    let open = 0, most = 0;
    const releases: Array<() => void> = [];
    const { jobs, state } = setup({ slots: createJobSlots(1) });
    state.instances.set("claude", { ...state.instances.get("claude")!, generateText: async () => {
      open += 1; most = Math.max(most, open);
      await new Promise<void>((resolve) => releases.push(resolve));
      open -= 1;
      return "ok";
    } });
    const memory = [jobs.text("memory", "claude")!.generateText("a"), jobs.text("memory", "claude")!.generateText("b")];
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(open).toBe(1);
    const summary = jobs.text("compaction", "claude")!.generateText("c");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(open).toBe(2);
    while (releases.length || open) { releases.shift()?.(); await new Promise((resolve) => setTimeout(resolve, 5)); }
    expect(await Promise.all([...memory, summary])).toEqual(["ok", "ok", "ok"]);
    expect(most).toBe(2);
  });
});
