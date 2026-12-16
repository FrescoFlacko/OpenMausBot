import { describe, expect, it } from "vitest";

import { teamVaultReport } from "./team-vault-report.ts";

const BOTS = [
  { id: "b1", name: "Ledger" },
  { id: "b2", name: "Scout" },
  { id: "b3", name: "Hidden", hidden: true },
  { id: "b4", name: "Ada's MausBot", defaultBot: { person: "p_ada" } },
];

describe("the team's Vault in the Admin's report", () => {
  it("names each secret, when it was added and the team bots that may use it, never a member's own MausBot", () => {
    const report = teamVaultReport({
      secrets: [{ name: "Stripe key", createdAt: Date.UTC(2026, 10, 1), bots: "all" }, { name: "Deploy key", createdAt: Date.UTC(2026, 10, 2), bots: ["b2", "b4", "gone"] }],
      bots: BOTS,
    });
    expect(report).toEqual({
      secrets: [
        { name: "Stripe key", addedAt: "2026-11-01T00:00:00.000Z", usedBy: ["Ledger", "Scout"] },
        { name: "Deploy key", addedAt: "2026-11-02T00:00:00.000Z", usedBy: ["Scout"] },
      ],
      providers: [],
    });
  });
});
