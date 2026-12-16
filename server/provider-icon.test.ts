import { describe, expect, it } from "vitest";
import type { AppConfig } from "./config.ts";
import { instanceLook, providerIconPatchSchema, withInstanceIcon } from "./provider-icon.ts";

const preset = { kind: "preset", preset: "cohere" } as const;
const custom = { kind: "custom", dataUrl: "data:image/png;base64,iVBORw0KGgo=" } as const;

describe("an instance's mark", () => {
  it("is a stored icon, preset or custom, and the driver's own otherwise", () => {
    expect(instanceLook({ driver: "copilotAgent", icon: preset })).toEqual({ icon: preset });
    expect(instanceLook({ driver: "copilotAgent", icon: custom })).toEqual({ icon: custom });
    expect(instanceLook({ driver: "copilotAgent" })).toEqual({});
    expect(instanceLook(undefined)).toEqual({});
  });

  it("is stored on a saved instance and cleared with null, leaving the config it was given alone", () => {
    const cfg: AppConfig = { instances: { githubCopilot: { driver: "copilotAgent" } } };
    const set = withInstanceIcon(cfg, "githubCopilot", preset);
    expect(set.ok).toBe(true);
    expect(set.config.instances?.githubCopilot?.icon).toEqual(preset);
    expect(cfg.instances?.githubCopilot?.icon).toBeUndefined();
    const cleared = withInstanceIcon(set.config, "githubCopilot", null);
    expect(cleared.config.instances?.githubCopilot).not.toHaveProperty("icon");
    expect(withInstanceIcon(cfg, "missing", preset)).toMatchObject({ ok: false, config: cfg });
  });

  it("takes only a known preset or a custom picture", () => {
    expect(providerIconPatchSchema.safeParse({ icon: preset }).success).toBe(true);
    expect(providerIconPatchSchema.safeParse({ icon: custom }).success).toBe(true);
    expect(providerIconPatchSchema.safeParse({ icon: null }).success).toBe(true);
    expect(providerIconPatchSchema.safeParse({ icon: { kind: "preset", preset: "not-a-mark" } }).success).toBe(false);
    expect(providerIconPatchSchema.safeParse({ icon: preset, extra: true }).success).toBe(false);
  });
});
