import { describe, expect, it } from "vitest";

import { otherProviderSelection } from "./checker-model.ts";
import type { SelectableInstance } from "./default-model-selection.ts";

const ai = (instanceId: string, driverKind: string, model: string, extra: Partial<SelectableInstance> = {}): SelectableInstance => ({
  instanceId, driverKind, snapshot: { state: "available", authenticated: true }, models: { default: model, options: [{ id: model, label: model }] }, ...extra,
});
const copilot = ai("githubCopilot", "copilotAgent", "auto");
const other = ai("other", "otherAgent", "other-default");

describe("otherProviderSelection", () => {
  it("picks another provider's model when one is ready", () => {
    expect(otherProviderSelection([copilot, other], { instanceId: "githubCopilot", model: "auto" })).toEqual({ instanceId: "other", model: "other-default" });
  });

  it("falls back to the same provider when no other is ready: signed out, turned off, refused or free backup do not count", () => {
    const signedOut = { ...other, snapshot: { state: "available" as const, authenticated: false } };
    const off = { ...other, enabled: false };
    const free = ai("free", "freeAgent", "free-model", { snapshot: { state: "available", authenticated: true, freeFallback: true } });
    for (const candidate of [signedOut, off, free]) {
      expect(otherProviderSelection([copilot, candidate], { instanceId: "githubCopilot", model: "auto" })).toEqual({ instanceId: "githubCopilot", model: "auto" });
    }
    expect(otherProviderSelection([copilot, other], { instanceId: "githubCopilot", model: "auto" }, { refusal: (instance) => instance.instanceId === "other" ? "blocked" : undefined }))
      .toEqual({ instanceId: "githubCopilot", model: "auto" });
  });

  it("is null when nothing is ready", () => {
    const signedOut = { ...copilot, snapshot: { state: "available" as const, authenticated: false } };
    expect(otherProviderSelection([signedOut], { instanceId: "githubCopilot", model: "auto" })).toBeNull();
  });
});
