import { describe, expect, it } from "vitest";

import { aiSignInKey, rankAis } from "./ai-ranking.ts";

type Row = { id: string; driverKind: string; snapshot?: { freeFallback?: boolean } };
const row = (id: string, driverKind: string, snapshot?: Row["snapshot"]): Row => ({ id, driverKind, ...(snapshot ? { snapshot } : {}) });
const ids = (rows: readonly Row[]) => rows.map((entry) => entry.id);

const copilot = row("githubCopilot", "copilotAgent");
const custom = row("myAgent", "customAgent");
const other = row("other", "otherAgent");
const free = row("free", "otherAgent", { freeFallback: true });

describe("one ranking of the AIs a new person has", () => {
  it("puts GitHub Copilot first, then the rest in config order", () => {
    expect(ids(rankAis([custom, other, copilot]))).toEqual(["githubCopilot", "myAgent", "other"]);
  });

  it("keeps an engine on free models only last", () => {
    expect(ids(rankAis([free, other]))).toEqual(["other", "free"]);
    expect(ids(rankAis([free]))).toEqual(["free"]);
  });

  it("never reorders the list it is given", () => {
    const list = [other, copilot];
    rankAis(list);
    expect(ids(list)).toEqual(["other", "githubCopilot"]);
    expect(rankAis([])).toEqual([]);
  });
});

describe("a sign-in, as a test result's key", () => {
  it("changes when the sign-in changes, and only then", () => {
    const signedIn = { state: "available", authenticated: true, account: { email: "a@example.test" } };
    expect(aiSignInKey(signedIn)).toBe(aiSignInKey({ ...signedIn, version: "2.0.0" }));
    expect(aiSignInKey(signedIn)).not.toBe(aiSignInKey({ ...signedIn, account: { email: "b@example.test" } }));
    expect(aiSignInKey(signedIn)).not.toBe(aiSignInKey({ ...signedIn, authenticated: false }));
    expect(aiSignInKey({ state: "available", authenticated: true, freeFallback: true }))
      .not.toBe(aiSignInKey({ state: "available", authenticated: true }));
  });
});
