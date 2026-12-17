// Pins the bytes of OpenMausBot's own prompt text a turn carries: the fixed sections of a bot's system prompt and the
// stable and volatile halves a turn sends. Each may move at most 2% either way (lower a number to lock in a win); a bigger change moves its baseline by hand.
import { describe, expect, it } from "vitest";
import { chiefOfStaffSystemPrompt } from "./chief-of-staff.ts";
import { withVolatileNote } from "./drivers/prompt-split.ts";
import { REPLY_HABITS_PROMPT } from "./reply-habits.ts";
import { setupSystemPrompt } from "./setup-mode.ts";
import { memoryRulesPrompt, workspaceDir } from "./workspace.ts";
import {
  AGENTS_TOOL_BRIDGE_PROMPT, CREDENTIAL_PROMPT, PROFILE_PROMPT, SHELL_HANDOFF_PROMPT, TEAM_MEMORY_PROMPT, TRIGGER_PROMPT, botPersona, buildSystemPrompt, type PromptPart,
} from "./system-prompt.ts";

const BOT = { id: "bot-budget", name: "Kiwi" };

/** The fixed parts every direct chat with the agents tools carries, in the order the harness builds them. */
function directChatParts(setup: boolean): PromptPart[] {
  return [
    { id: "setup", label: "Setup", text: setupSystemPrompt(setup, { skills: true }) },
    { id: "credential", label: "Credentials", text: CREDENTIAL_PROMPT },
    { id: "routine", label: "Triggers", text: TRIGGER_PROMPT },
    { id: "profile", label: "Profile changes", text: PROFILE_PROMPT },
    { id: "team-memory", label: "Team memory", text: TEAM_MEMORY_PROMPT },
  ];
}

async function measured(): Promise<Record<string, number>> {
  const bytes = (text: string) => Buffer.byteLength(text, "utf8");
  const chat = buildSystemPrompt(botPersona(BOT), "", directChatParts(false), { env: {} });
  const setup = buildSystemPrompt(botPersona(BOT), "", directChatParts(true), { env: {} });
  const chief = chiefOfStaffSystemPrompt(BOT.id, [{ ...BOT, chiefOfStaff: true }] as never, true, undefined, [] as never);
  return {
    "reply-habits": bytes(REPLY_HABITS_PROMPT),
    "tool-bridge": bytes(AGENTS_TOOL_BRIDGE_PROMPT),
    "shell-handoff": bytes(SHELL_HANDOFF_PROMPT),
    "chief-of-staff": bytes(chief),
    // The bot's own memory paths vary with the data folder, so they count as empty strings here.
    "memory-rules": bytes(memoryRulesPrompt(BOT.id, { managedWrites: true }).replaceAll(JSON.stringify(workspaceDir(BOT.id)).slice(0, -1), "\"")),
    ...Object.fromEntries(directChatParts(true).map((part) => [part.id, bytes(part.text)])),
    "direct-chat": bytes(chat.stable),
    "setup-chat": bytes(setup.stable),
    "volatile-note": bytes(withVolatileNote("", "x", true)) - 1,
  };
}

/** Bytes when the budget was last set. */
const PROMPT_BUDGET_BASELINE: Record<string, number> = {
  // +278 on purpose: say what you will deliver, own an undone look-up.
  // +137 on purpose: a learned skill's format for a task (its next steps, owners, due dates) wins over "stop when done".
  // +281 on purpose: keep replies short and scannable (a few lines, under about 120 words; no restated question, bullets for points or steps, tables only to compare).
  // +281 on purpose: finish every step or test they listed before replying; the length guide is for that one report.
  "reply-habits": 2745,
  "tool-bridge": 593,
  // +365 on purpose: a Copilot bot without OpenMausBot's MCP servers reaches its teammates through omb-handoff in its shell.
  "shell-handoff": 365,
  "chief-of-staff": 4856,
  // +290 on purpose: how to do one kind of task (format, required fields, corrections) goes in that task's skill, not MEMORY.md.
  "memory-rules": 2338,
  // -415: connected apps (Composio) left the setup guidance with the external-apps strip.
  "setup": 1981,
  "credential": 668,
  // +308 on purpose: a schedule whose check usually finds nothing gets a script, so its quiet ticks cost no AI tokens.
  "routine": 2783,
  "profile": 931,
  "team-memory": 286,
  "direct-chat": 7457,
  "setup-chat": 9438,
  "volatile-note": 178,
};

describe("OpenMausBot's prompt text per turn", () => {
  it("stays within its pinned budget", async () => {
    const now = await measured();
    expect(Object.keys(now).sort()).toEqual(Object.keys(PROMPT_BUDGET_BASELINE).sort());
    for (const [name, baseline] of Object.entries(PROMPT_BUDGET_BASELINE)) {
      const ratio = now[name]! / baseline;
      expect(ratio, `${name}: ${now[name]} bytes against ${baseline}`).toBeGreaterThanOrEqual(0.98);
      expect(ratio, `${name}: ${now[name]} bytes against ${baseline}`).toBeLessThanOrEqual(1.02);
    }
  });
});
