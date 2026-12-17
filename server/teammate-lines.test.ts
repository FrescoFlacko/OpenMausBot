import { describe, expect, it } from "vitest";

import { createGoalCards } from "./host/goal-cards.ts";
import { sentRow, teammateResultRow, WAIT_CARD_CLOSED_REASON } from "./host/handoff-sent.ts";
import { briefCrossingLabel, recallCrossingLabel } from "./recall-disclosure.ts";
import { serverLine } from "./server-lines.ts";
import type { Message } from "./store.ts";
import { queuedBehindPersonText, settledWaitingChip } from "./waiting-on-person.ts";

const ada = { id: "ada", name: "Ada", color: "blue" as const };
const biber = { id: "biber", name: "Biber", color: "red" as const };

describe("what a conversation shows about a teammate's work", () => {
  it("says a hand-off went out", () => {
    expect(sentRow({ sender: ada, recipient: biber, threadId: "t", via: "direct" }).tool?.name).toBe("Sent to Biber");
    expect(sentRow({ sender: ada, recipient: biber, threadId: "t", via: "direct", room: { id: "g", name: "Launch", here: true } }).tool?.name)
      .toBe("Sent to Biber directly: it isn't in this room.");
    expect(sentRow({ sender: ada, recipient: biber, threadId: "t", via: "lane", room: { id: "g", name: "Launch", here: false } }).tool?.name).toBe("Sent to Biber · Launch");
    expect(sentRow({ sender: ada, recipient: biber, threadId: "t", via: "direct" }).threadRef?.title).toBe("Teammate work");
  });

  it("says how the work came back", () => {
    expect(teammateResultRow(undefined, { status: "completed", result: "Done", groupId: "g" }, "Biber", undefined, "Launch")).toBe("Biber replied · Launch");
    expect(teammateResultRow(undefined, { status: "failed", result: "boom\nmore" }, "Biber", undefined, undefined)).toBe("Biber — failed: boom");
    expect(teammateResultRow(undefined, { status: "completed", result: "" }, undefined, "team access changed", undefined)).toBe("Result withheld: team access changed");
    expect(teammateResultRow(undefined, { status: "cancelled", result: "stopped" }, undefined, undefined, undefined)).toBe("Teammate — cancelled: stopped");
  });

  it("keeps the card wait cancellation reason byte-identical to English", () => {
    expect(WAIT_CARD_CLOSED_REASON).toBe("The card it waited on was replaced or closed");
    expect(serverLine(undefined, "server.teammates.waitCardClosed")).toBe(WAIT_CARD_CLOSED_REASON);
  });

  it("shows a cancelled card wait", () => {
    expect(teammateResultRow(undefined, { status: "cancelled", result: WAIT_CARD_CLOSED_REASON }, "Biber", undefined, undefined))
      .toBe("Biber — cancelled: The card it waited on was replaced or closed");
  });

  it("keeps other cancellation diagnostics unchanged", () => {
    expect(teammateResultRow(undefined, { status: "cancelled", result: "A different stop reason\nmore" }, "Biber", undefined, undefined))
      .toBe("Biber — cancelled: A different stop reason");
  });

  it("says what came of a teammate's question or approval, and what waits behind the person", () => {
    expect(settledWaitingChip("Biber", "answer", "allow", "user")).toEqual({ name: "@Biber got your answer", ok: true });
    expect(settledWaitingChip("Biber", "approval", "allow", "timeout").name).toBe("Nobody answered @Biber's approval in time — that step did not run");
    expect(settledWaitingChip("Biber", "approval", "deny", "user")).toEqual({ name: "@Biber's request was denied", ok: false });
    expect(queuedBehindPersonText("Biber", "question", "Release")).toBe("Queued for @Biber behind your answer in “Release”");
    expect(recallCrossingLabel("Biber", 1)).toBe("Biber recalled 1 message from its private chat with you");
    expect(briefCrossingLabel("Biber", 3)).toBe("Biber's recent-work brief covers 3 private chats with you");
  });

  it("writes a room goal's card", () => {
    const lines: Message[] = [];
    const store = {
      appendMessage: (_threadId: string, message: Omit<Message, "id" | "at">) => { const full = { id: `m${lines.length + 1}`, at: 1, ...message } as Message; lines.push(full); return full; },
      bot: () => null,
      messagesFor: () => lines,
      patchMessage: (_threadId: string, id: string, patch: Partial<Message>) => { const line = lines.find((one) => one.id === id)!; Object.assign(line, patch); return line; },
    };
    const goals = createGoalCards({ store: store as never, routines: () => null, notify: () => {}, routineSourceOwner: () => null, routineSourceThread: () => null });
    const run = goals.start("room", biber, "Ship the release", "run-1");
    expect(lines[0]!.text).toBe("Goal in progress: Biber is coordinating this goal.");
    expect(lines[0]!.goalRun?.detail).toBe("Biber is coordinating this goal.");
    goals.finish("room", run, "needs-input", "Which version?", () => true);
    expect(lines[0]!.text).toBe("Goal needs your input: Which version?");
  });
});
