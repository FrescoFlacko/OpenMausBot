// A job runs only on the bot's own engine: one without a call for it gets no text, and the caller keeps its built-in
// fallback, so background chores never spend the plan's requests on another engine.
import { randomUUID } from "node:crypto";

import type { MemoryModelRun, MemoryModelSelection, MemoryModelStatus } from "../shared/memory-model.ts";
import { backgroundTextSlots, type JobSlots } from "./job-slots.ts";
import type { ModelSelection, ProviderAdapter, ProviderInstance, SmallModelFallback, TextGenerationOptions } from "./contracts.ts";
import { refusesModel } from "./quick-model-fallback.ts";
import type { LightModel, LightModelEngine } from "./suggested-reply/light-model.ts";
import { fastModelFor } from "./turn-route.ts";
import type { UsageRow, UsageTrigger } from "./usage-ledger.ts";

/** Goes into a CLI's argv: never a leading dash, no space or control character. */
export const ONE_OFF_MODEL_ID = /^[A-Za-z0-9][\x21-\x7e]*$/;

/** "representative": a person's assistant answering a teammate's question for them, which must never get tools. */
/** "side-question": a /btw question beside a chat, on that chat's own engine and never added to it: the one-off text call,
 * or on an engine without one (ACP engines) its background call, which runs with no MCP servers in an empty folder. */
/** "suggested-reply": the composer's next-line suggestion, only ever on the bot's own engine's smallest model. */
export type SideJob = "compaction" | "memory" | "skill-review" | "setup-suggestions" | "representative" | "status-reply" | "skill-burger" | "suggested-reply" | "thread-title" | "side-question" | "quick-actions";

export type SideJobInstance = Pick<ProviderInstance, "instanceId" | "driverKind" | "enabled" | "generateText" | "generateMemoryText" | "models" | "quickModelsUsable" | "openRouter"> & {
  adapter: { capabilities: Pick<ProviderAdapter["capabilities"], "agentsMcp"> };
};

export interface SideJobBot {
  id: string;
  name: string;
  /** Where a spend alert a call raises is shown. */
  threadId: string;
  modelSelection: { instanceId: string; model?: string };
  memoryModel?: MemoryModelSelection;
  helperModel?: boolean;
}

export interface SideJobText {
  via: "engine" | "helper";
  memoryModel?: MemoryModelStatus;
  generateText: (prompt: string, options?: SideJobTextOptions) => Promise<string>;
}

/** `waiting`: the call has to wait for a free slot (other bots' background calls); `started`: it starts now, after waiting
 * or at once. A call that is never queued calls neither. */
export type SideJobTextOptions = Pick<TextGenerationOptions, "signal" | "timeoutMs" | "maxOutputTokens" | "finalTextOnly"> & {
  waiting?(): void;
  started?(): void;
  onMemoryModel?(result: MemoryModelRun): void;
};

export interface SideJobsDeps {
  bot: (botId: string) => SideJobBot | null | undefined;
  instance: (instanceId: string) => SideJobInstance | null | undefined;
  refusal: (instance: SideJobInstance) => string | undefined;
  /** Small models each engine instance refused, kept across restarts. */
  smallModels: { refused(instanceId: string): ReadonlySet<string>; remember(instanceId: string, model: string): void };
  /** Hosted workspaces only. */
  modelAllowed?: (selection: { instanceId: string; model: string }) => boolean;
  assertWithinBudget: (botId?: string) => void;
  book: (row: Omit<UsageRow, "at" | "costSource">, tokensReported: boolean, notificationThreadId: string) => void;
  log?: (line: string) => void;
  /** How many background jobs run at once, across bots. */
  slots?: JobSlots;
  /** The smallest model of an engine a suggested reply may run on; without it, or when it answers null, there is none. */
  lightModel?: (engine: LightModelEngine, refused: ReadonlySet<string>) => LightModel | null;
}

interface SideJobContext {
  threadId?: string;
  instance?: SideJobInstance | null;
  modelSelection?: SideJobBot["modelSelection"];
  titleModel?: Pick<ModelSelection, "instanceId" | "model"> | null;
  ownOnly?: boolean;
}

export interface SideJobs {
  /** Null when nobody can write it. `at.instance` and `at.modelSelection` identify the conversation's engine and model. */
  text(job: SideJob, botId: string, at?: SideJobContext): SideJobText | null;
}

type TextCall = (prompt: string, options?: TextGenerationOptions) => Promise<string>;

/** Jobs someone is waiting on, and the representative, which must never get tools, run only on a one-off text call:
 * generateMemoryText starts a whole agent process. */
const ONE_OFF_ONLY: ReadonlySet<SideJob> = new Set(["compaction", "setup-suggestions", "quick-actions", "representative", "status-reply", "skill-burger", "thread-title"]);

function ownCall(job: SideJob, instance: SideJobInstance): TextCall | undefined {
  const call = ONE_OFF_ONLY.has(job) ? instance.generateText : instance.generateText ?? instance.generateMemoryText;
  return call?.bind(instance);
}

/** A turn or a person is waiting on these, or the caller already holds a slot. */
const NEVER_QUEUED: ReadonlySet<SideJob> = new Set(["compaction", "representative", "status-reply", "thread-title", "side-question"]);
/** A person sees these soon (a new bot's suggestions card): they wait ahead of memory upkeep and skill review. */
const SEEN_SOON: ReadonlySet<SideJob> = new Set(["setup-suggestions", "quick-actions", "skill-burger", "suggested-reply"]);

export function createSideJobs(deps: SideJobsDeps): SideJobs {
  const ownFallback = (bot: SideJobBot, instance: SideJobInstance): SmallModelFallback => ({
    ...(bot.modelSelection.instanceId === instance.instanceId && bot.modelSelection.model ? { model: bot.modelSelection.model } : {}),
    refused: deps.smallModels.refused(instance.instanceId),
    onRefused: (model) => {
      deps.log?.(`small model ${model} refused on ${instance.instanceId}: background text runs on the bot's own model`);
      deps.smallModels.remember(instance.instanceId, model);
    },
  });

  /** The engine's fastest model by the quick-turn rule. */
  const quickModel = (bot: SideJobBot, own: SideJobInstance): { model?: string } => {
    if (own.quickModelsUsable?.() === false) return {};
    const current = bot.modelSelection.instanceId === own.instanceId && bot.modelSelection.model ? bot.modelSelection.model : own.models.default;
    const model = fastModelFor(own.models, current, deps.smallModels.refused(own.instanceId));
    return model && (!deps.modelAllowed || deps.modelAllowed({ instanceId: own.instanceId, model })) ? { model } : {};
  };

  /** A refused quick model is remembered, so the next card skips it; there is no time left to retry this one. */
  const rememberRefusal = (write: SideJobText["generateText"], own: SideJobInstance, model: string): SideJobText["generateText"] =>
    async (prompt, options) => {
      try {
        return await write(prompt, options);
      } catch (error) {
        if (refusesModel(error instanceof Error ? error.message : String(error), model)) deps.smallModels.remember(own.instanceId, model);
        throw error;
      }
    };

  /** Every call checks the spend limit: one upkeep pass makes several in a row. */
  const booked = (job: SideJob, bot: SideJobBot, instance: SideJobInstance, call: TextCall, trigger: UsageTrigger, fixed: () => TextGenerationOptions): SideJobText["generateText"] =>
    async (prompt, options) => {
      const { checkModel, ...generation } = fixed();
      const budgetBot = job === "thread-title" ? bot.id : undefined;
      if (!checkModel) deps.assertWithinBudget(budgetBot);
      const threadId = job === "thread-title" ? bot.threadId : `${job}-${randomUUID()}`;
      return call(prompt, {
        ...options,
        ...generation,
        // The thread a title is for also fills a server's {threadId} request header.
        ...(job === "thread-title" ? { finalTextOnly: true, threadId: bot.threadId } : {}),
        ...(checkModel ? { checkModel: (model: string) => {
          checkModel(model);
          deps.assertWithinBudget(budgetBot);
        } } : {}),
        onUsage: (usage) => {
          deps.book({
            botId: bot.id,
            botName: bot.name,
            threadId,
            instanceId: instance.instanceId,
            driverKind: instance.driverKind,
            model: usage.model,
            input: usage.input ?? 0,
            output: usage.output ?? 0,
            ...(usage.cachedInput !== undefined ? { cachedInput: usage.cachedInput } : {}),
            costUsd: usage.costUsd ?? null,
            trigger,
          }, usage.input !== undefined && usage.output !== undefined, bot.threadId);
          generation.onUsage?.(usage);
        },
      });
    };

  /** Pinned to the light model: its refusal fails the call rather than running on the bot's own model. */
  const lightText = (bot: SideJobBot, own: SideJobInstance): SideJobText | null => {
    const refused = deps.smallModels.refused(own.instanceId);
    const light = deps.lightModel?.(own, refused);
    if (!light || (deps.modelAllowed && !deps.modelAllowed({ instanceId: own.instanceId, model: light.model }))) return null;
    const call = (light.call === "text" ? own.generateText : own.generateMemoryText)?.bind(own);
    if (!call) return null;
    const pinned: TextGenerationOptions = { model: light.model, fallback: { model: light.model, refused, onRefused: (model) => deps.smallModels.remember(own.instanceId, model) } };
    return { via: "engine", generateText: rememberRefusal(booked("suggested-reply", bot, own, call, { kind: "bot", botId: bot.id }, () => pinned), own, light.model) };
  };

  const slots = deps.slots ?? backgroundTextSlots;
  const queued = (job: SideJob, found: SideJobText | null): SideJobText | null => found && !NEVER_QUEUED.has(job)
    ? { ...found, generateText: (prompt, { waiting, started, ...options } = {}) => slots.run(() => {
      started?.();
      return found.generateText(prompt, options);
    }, { signal: options.signal, interactive: SEEN_SOON.has(job), onWait: waiting }) }
    : found;

  function find(job: SideJob, botId: string, at: SideJobContext): SideJobText | null {
    const record = deps.bot(botId);
    if (!record) return null;
    const bot = at.threadId ? { ...record, threadId: at.threadId } : record;
    const selection = (job === "thread-title" ? at.modelSelection : undefined) ?? bot.modelSelection;
    const own = at.instance ?? deps.instance(selection.instanceId);
    if (!own || deps.refusal(own)) return null;
    const ownTitleModel = selection.instanceId === own.instanceId ? selection.model : undefined;
    if (job === "thread-title") {
      if (!own.enabled || (deps.modelAllowed && (!ownTitleModel || !deps.modelAllowed({ instanceId: own.instanceId, model: ownTitleModel })))) return null;
      if (at.titleModel && !at.ownOnly) {
        const { instanceId, model } = at.titleModel;
        const target = deps.instance(instanceId);
        if (!target?.enabled || !target.generateText || deps.refusal(target) || deps.modelAllowed?.(at.titleModel) === false) return null;
        const option = target.models.options.find(({ id }) => id === model);
        if (option?.orgBlocked || option?.needsCliUpdate) return null;
        return { via: "engine", generateText: booked(job, bot, target, target.generateText.bind(target), { kind: "bot", botId: bot.id }, () => ({ model })) };
      }
    }
    if (job === "suggested-reply") return lightText(bot, own);
    if (job === "memory" && bot.memoryModel?.instanceId === own.instanceId) return null;
    // The review's changes are written with the bot's own skill tools, whoever read the conversation.
    if (job === "skill-review" && own.adapter.capabilities.agentsMcp !== true) return null;
    const call = ownCall(job, own);
    if (call) {
      // The summary belongs to a turn that already passed the spend limit and is not booked on its own.
      if (job === "compaction") return { via: "engine", generateText: call };
      if (job === "setup-suggestions" || job === "quick-actions") {
        const quick = quickModel(bot, own);
        const write = booked(job, bot, own, call, { kind: "bot", botId: bot.id }, () => ({ fallback: ownFallback(bot, own), ...quick }));
        return { via: "engine", generateText: quick.model ? rememberRefusal(write, own, quick.model) : write };
      }
      return { via: "engine", generateText: booked(job, bot, own, call, { kind: "bot", botId: bot.id }, () => job === "thread-title" ? { model: ownTitleModel } : { fallback: ownFallback(bot, own) }) };
    }
    return null;
  }
  return {
    text: (job, botId, at = {}) => queued(job, find(job, botId, at)),
  };
}
