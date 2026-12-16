import { describe, expect, it } from "vitest";

import { engineImageTool, signInWithoutPictures, type EngineImageFacts, type EngineImageTool } from "../shared/engine-images.ts";
import { botEngineImageTool, createEngineImages, ENGINE_IMAGE_DROPPED, engineImagesPrompt } from "./engine-images.ts";
import { applyOneShotEnv } from "./drivers/acp/background-text.ts";

const signedIn = { state: "available" as const, authenticated: true };
const COPILOT: EngineImageFacts = { driverKind: "copilotAgent", snapshot: { ...signedIn, billing: "subscription" } };
const OWN_TOOL: EngineImageTool = { engine: "fixture", tools: ["image_gen", "image_edit"] };

describe("which sign-ins make pictures with the engine's own tool", () => {
  it("is none: GitHub Copilot's sign-in needs a picture provider in the app", () => {
    expect(engineImageTool(COPILOT)).toBeNull();
    expect(signInWithoutPictures(COPILOT)).toBe(true);
    expect(signInWithoutPictures({ driverKind: "copilotAgent", snapshot: { state: "available", authenticated: false } })).toBe(false);
    expect(signInWithoutPictures({ driverKind: "copilotAgent", snapshot: { state: "unavailable", authenticated: true } })).toBe(false);
    expect(signInWithoutPictures({ ...COPILOT, access: "api" })).toBe(false);
    expect(botEngineImageTool(COPILOT, {})).toBeNull();
  });
});

describe("what the bot is told", () => {
  it("no picture provider and an engine tool: use it, counted against the plan, never ask for a key", () => {
    const text = engineImagesPrompt({ appTools: false, engine: OWN_TOOL });
    expect(text).toContain("use your own image_gen or image_edit tool");
    expect(text).toContain("counted against the person's plan");
    expect(text).toContain("Never ask the person for an image key.");
    expect(text).not.toContain("Settings");
  });

  it("a picture provider and the engine's own tool: generate_image first, the engine's tool only when asked", () => {
    const text = engineImagesPrompt({ appTools: true, engine: OWN_TOOL });
    expect(text).toContain("use generate_image");
    expect(text).toContain("only when the person asks for it");
  });

  it("nothing without an engine tool", () => {
    expect(engineImagesPrompt({ appTools: false, engine: null })).toBe("");
    expect(engineImagesPrompt({ appTools: true, engine: null })).toBe("");
    const host = createEngineImages({ maxPerTurn: () => undefined, personTurn: () => true, appReady: () => false, facts: () => COPILOT });
    expect(host.part({ instanceId: "githubCopilot", driverKind: "copilotAgent" }, {}, true)).toEqual({ id: "images", label: "Pictures", text: "" });
  });
});

describe("the limits on pictures an engine makes", () => {
  const setup = (options: { maxPerTurn?: number; person?: boolean } = {}) => {
    return { host: createEngineImages({ maxPerTurn: () => options.maxPerTurn, personTurn: () => options.person ?? false, appReady: () => false, facts: () => COPILOT }) };
  };

  it("turns the engine's tool off for a turn no person started and a bot with Images off", () => {
    const { host } = setup();
    expect(host.turn("t", true)).toEqual({});
    expect(host.turn("t", false)).toEqual({ noEngineImages: true });
    expect(host.turn("t", true, ["images"])).toEqual({ noEngineImages: true });
  });

  it("lands a person's picture and refuses past the images per reply", () => {
    const { host } = setup({ maxPerTurn: 2 });
    host.turn("t", true);
    expect(() => host.land("t", 0)).not.toThrow();
    expect(() => host.land("t", 2)).toThrow(ENGINE_IMAGE_DROPPED.perReply(2));
    expect(() => host.land("t", 1)).not.toThrow();
  });

  it("has no daily limit: the engine's tool stays on and its pictures keep landing however many were made today", () => {
    const { host } = setup({ person: true, maxPerTurn: 9 });
    for (let i = 0; i < 101; i++) {
      expect(host.turn(`t${i}`, true)).toEqual({});
      expect(() => host.land(`t${i}`, 0)).not.toThrow();
    }
  });

  it("drops a picture from a turn no person started, and asks the harness about a turn it did not dispatch", () => {
    const routine = setup();
    routine.host.turn("t", false);
    expect(() => routine.host.land("t", 0)).toThrow(ENGINE_IMAGE_DROPPED.notPerson);
    expect(() => routine.host.land("unseen", 0)).toThrow(ENGINE_IMAGE_DROPPED.notPerson);
    expect(() => setup({ person: true }).host.land("unseen", 0)).not.toThrow();
  });
});

describe("how the engines turn their own tool off", () => {
  it("an engine's background one-shot (titles, memory, suggested replies) always starts with them off", () => {
    const env: Record<string, string | undefined> = {};
    const applyTurnEnv = (into: Record<string, string | undefined>, ctx: { noEngineImages?: true }) => { if (ctx.noEngineImages) into.IMAGE_TOOL = "off"; };
    applyOneShotEnv({ applyTurnEnv }, env, {}, { default: "", options: [] }, { fullAuto: false, cwd: "/tmp", threadId: "t", mcpServers: [] });
    expect(env).toEqual({ IMAGE_TOOL: "off" });
  });
});
