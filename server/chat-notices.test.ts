import { describe, expect, it } from "vitest";

import englishCatalog from "../src/locales/en.json" with { type: "json" };
import { failedTurnCause } from "../shared/failed-turn.ts";
import { CHAT_NOTICE, chatNotice, failedNoticeTool, noticeTool, productParams, setNoticeProduct } from "./chat-notices.ts";
import { serverLine } from "./server-lines.ts";
import { heldMemberLine, isHeldMemberLine } from "./room-holds.ts";
import { stoppedLine } from "./host/person-first.ts";

describe("chat notices", () => {
  it("the catalog's chat notices are exactly the ones the server writes", () => {
    const clientLabels = new Set(["chat.notice.signIn", "chat.notice.signInHint"]);
    const catalog = Object.fromEntries(Object.entries(englishCatalog).filter(([key]) => key.startsWith("chat.notice.") && !clientLabels.has(key)));
    expect(catalog).toEqual(CHAT_NOTICE);
  });

  it("names the product a notice speaks of, and sends that name with it so every reader words it the same", () => {
    expect(productParams("chat.notice.usageLimit", { provider: "Codex", detail: "" })).toEqual({ provider: "Codex", detail: "", app: "MausBot" });
    expect(productParams("chat.notice.usageLimitNoPlan", { provider: "Codex", detail: "" })).toEqual({ provider: "Codex", detail: "" });
    expect(productParams("chat.notice.usageLimit", { provider: "Codex", detail: "", app: "Acme" })).toEqual({ provider: "Codex", detail: "", app: "Acme" });
    try {
      setNoticeProduct("Acme Bots");
      expect(chatNotice("chat.notice.claudeLimit", { limit: "chat.notice.part.weeklyLimit", meanwhile: "chat.notice.part.chooseModel" }))
        .toBe("Your Claude weekly limit is used up. This is Claude's limit, not your Acme Bots plan. For now, choose another model for this bot.");
      expect(failedNoticeTool("chat.notice.usageLimit", { provider: "Codex", detail: "" }).nameParams).toEqual({ provider: "Codex", detail: "", app: "Acme Bots" });
    } finally {
      setNoticeProduct("MausBot");
    }
  });

  it("keeps the English name and adds the code beside it", () => {
    expect(noticeTool("chat.notice.cutOffByRestart", { name: "Scout" }, { ok: true })).toEqual({
      ok: true,
      name: "Scout was cut off by a restart; resuming",
      nameCode: "chat.notice.cutOffByRestart",
      nameParams: { name: "Scout" },
    });
    expect(noticeTool("chat.notice.resumingAfterRestart", undefined, { ok: true })).toEqual({
      ok: true, name: "Resuming after a restart", nameCode: "chat.notice.resumingAfterRestart",
    });
  });

  it("codes only the cause of a failed turn, after its marker", () => {
    const tool = failedNoticeTool("chat.notice.stalled", { minutes: 20 });
    expect(tool).toEqual({
      name: "error: no activity for 20 minutes — the turn was stopped",
      ok: false,
      nameCode: "chat.notice.stalled",
      nameParams: { minutes: 20 },
    });
    expect(failedTurnCause(tool.name)).toBe("no activity for 20 minutes — the turn was stopped");
  });

  it("scrubs a secret from a failed turn's cause and its params", () => {
    const token = "sk-ant-api03-" + "a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6";
    const tool = failedNoticeTool("chat.notice.stalledCommand", { command: `curl -H "Authorization: Bearer ${token}" https://example.com`, minutes: 120 });
    expect(tool.nameCode).toBe("chat.notice.stalledCommand");
    expect(tool.name).toContain("curl -H");
    expect(JSON.stringify(tool)).not.toContain(token);
  });

  it.each([
    ["server.teammates.resumedQuestion", "Resumed with a question from Scout, reviewing"],
    ["server.teammates.resumedQuestionRestart", "Resumed with a question from Scout after a restart, reviewing"],
    ["server.teammates.resumedResults", "Resumed with Scout results, reviewing"],
    ["server.teammates.resumedResultsRestart", "Resumed with Scout results after a restart, reviewing"],
    ["server.teammates.backWithResults", "Back with the work it handed on, reviewing"],
    ["server.teammates.backWithResultsRestart", "Back with the work it handed on after a restart, reviewing"],
  ] as const)("words %s on the server", (key, english) => {
    expect(serverLine(undefined, key, { who: "Scout" })).toBe(english);
  });

  it("words the interrupted step with its duration", () => {
    expect(stoppedLine(45_000)).toBe("Stopped a step that had run for 45 s, to answer you first");
    expect(stoppedLine(120_000)).toBe("Stopped a step that had run for 2 min, to answer you first");
  });

  it("words the held line the sentinel still recognises", () => {
    expect(heldMemberLine("Reviewer")).toBe("Reviewer is held (stopped by you) — @mention it or say resume");
    expect(isHeldMemberLine(heldMemberLine("Reviewer", "pt-br"))).toBe(true);
  });
});
