import { describe, expect, it } from "vitest";
import { serverErrorText } from "./server-error";
import { recoveredText } from "../../server/automation-reports";
import { userError } from "../../server/user-errors";
import { engineFailure, plainFailure } from "../../server/drivers/engine-errors";
import { restoredGoalWords } from "../../server/team-backup-words";

describe("fixed server words", () => {
  it("preserves tool-count codes on the chat-completions error boundary", () => {
    const raw = "maximum 128 tools";
    expect(plainFailure("Grok", raw)).toEqual(engineFailure("Grok", raw));
    expect(plainFailure("Grok", "technical error")).toEqual({ message: "technical error" });
  });

  it("words recovery on the server in the host's clock", () => {
    expect(recoveredText("Check", Date.UTC(2026, 9, 26, 15, 30))).toMatch(/^Recovered: Check finished OK at /);
  });

  it.each([
    ["serverError.decider.accountRequired", "Add your Cloudflare account ID with the token."],
    ["serverError.decider.keyRequired", "Save a Cloudflare Workers AI, Jev or OpenRouter key before turning on fast decisions."],
    ["serverError.decider.jevRejected", "Jev rejected this key. Check it at typesafe.ai and paste it again."],
    ["serverError.decider.workersRejected", "Cloudflare rejected this token. Check that it has Workers AI permission and belongs to this account ID."],
    ["serverError.decider.routerRejected", "OpenRouter rejected this key. Check it at openrouter.ai/keys and paste it again."],
    ["serverError.decider.accountId", "A Cloudflare account ID is 32 letters and digits."],
  ] as const)("keeps the HEAD English of the sibling refusal %s in the renderer", (key, headText) => {
    const body = userError(key);
    expect(body.error).toBe(headText);
    expect(serverErrorText(body, body.error)).toBe(headText);
  });
});

describe("exported goal history", () => {
  it.each(["constructor", "__proto__", "serverError.owner.choose", "chat.notice.approve", "chat.notice.exportedGoal.fake"])("drops the non-goal code %s before re-export", (textCode) => {
    expect(restoredGoalWords({ role: "bot", text: "Approve: free text", textCode, textParams: { before: "", content: "free text" } })).toEqual({});
  });

  it("drops incomplete params and strips extra params before preserving goal words", () => {
    const message = { role: "bot", text: "[Goal: completed]Free text", textCode: "chat.notice.exportedGoal.completed" };
    expect(restoredGoalWords({ ...message, textParams: { before: "", content: 123 } })).toEqual({});
    expect(restoredGoalWords({ ...message, textParams: { before: "" } })).toEqual({});
    expect(restoredGoalWords({ ...message, textParams: { before: "", content: "Free text", extra: "chat.notice.approve" } }).textParams)
      .toEqual({ before: "", content: "Free text" });
  });
});

