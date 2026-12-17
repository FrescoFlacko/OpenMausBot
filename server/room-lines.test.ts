import { describe, expect, it } from "vitest";

import { roomResetNote } from "./room-context.ts";
import { heldMemberLine, isHeldMemberLine } from "./room-holds.ts";
import { finishedWithoutSummaryLine } from "./room-reply.ts";
import { roomTurnTimeoutMessage } from "./room-turn-timeout.ts";
import { isServerLine } from "./server-lines.ts";

describe("a room's status rows", () => {
  it("read in English", () => {
    expect(heldMemberLine("Biber")).toBe("Biber is held (stopped by you) — @mention it or say resume");
    expect(finishedWithoutSummaryLine("Biber", true)).toBe("Biber finished without a summary — asking for a short result");
    expect(roomTurnTimeoutMessage("Biber", 1)).toBe("Biber's room turn made no progress for 1 minute and was stopped");
    expect(roomTurnTimeoutMessage("Biber", 20)).toBe("Biber's room turn made no progress for 20 minutes and was stopped");
    expect(roomResetNote("Biber", { reason: "threshold", percent: 92 }))
      .toBe("Biber's context was 92% full: compacted to a fresh session with the room's recent messages");
  });

  it("are recognized when read back", () => {
    expect(isHeldMemberLine(heldMemberLine("Ada Lovelace"))).toBe(true);
    expect(isHeldMemberLine("Biber is busy in another conversation — skipped this round")).toBe(false);
    expect(isServerLine("server.rooms.postedIn", "Posted in Standup")).toBe(true);
    expect(isServerLine("server.rooms.postedIn", "Posted Standup")).toBe(false);
  });
});

