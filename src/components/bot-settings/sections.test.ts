import { describe, expect, it } from "vitest";

import { BOT_SECTIONS, sectionMatches } from "./sections";

const found = (query: string) =>
  BOT_SECTIONS.filter((entry) => sectionMatches(entry, query.trim().toLowerCase())).map((entry) => entry.id);

describe("bot settings search", () => {
  it("keeps the English keywords and shows everything for an empty search", () => {
    expect(found("webhooks")).toEqual(["access"]);
    expect(found("")).toHaveLength(BOT_SECTIONS.length);
  });

  it("offers no Slack, Vault or connected-apps section", () => {
    const ids: string[] = BOT_SECTIONS.map((entry) => entry.id);
    for (const gone of ["slack", "vault"]) expect(ids).not.toContain(gone);
    expect(found("composio")).toEqual([]);
  });
});
