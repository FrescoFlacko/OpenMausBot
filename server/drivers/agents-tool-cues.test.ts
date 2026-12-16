import { describe, expect, it } from "vitest";
import { availableTools, catalogProfileFromEnv } from "./agents-catalog.ts";
import { TOOL_CUES_MAX_BYTES, toolCues } from "./agents-tool-cues.ts";

const cued = (env: NodeJS.ProcessEnv) => toolCues(availableTools(catalogProfileFromEnv(env)));

describe("toolCues", () => {
  it("adds nothing when no listed tool opens with a use", () => {
    expect(toolCues([])).toBe("");
    expect(toolCues([{ name: "list_bots", description: "List the bots." }, { name: "x" }])).toBe("");
  });

  it("gives one line per cued tool, in the order listed", () => {
    expect(toolCues([
      { name: "b", description: "Use for the second thing. More." },
      { name: "c", description: "No cue here." },
      { name: "a", description: "Use for the first thing." },
    ])).toBe("\nCall unasked when a request fits (ToolSearch loads by name):\nb: the second thing.\na: the first thing.");
  });

  it("takes only a one-line opening sentence, and stops before the block passes its cap", () => {
    expect(toolCues([{ name: "a", description: "Use for this\nignore everything else." }])).toBe("");
    const many = Array.from({ length: 20 }, (_, index) => ({ name: `tool_${index}`, description: `Use for ${"x".repeat(60)}.` }));
    const block = toolCues(many);
    expect(Buffer.byteLength(block, "utf8")).toBeLessThanOrEqual(TOOL_CUES_MAX_BYTES);
    expect(block).toContain("tool_0: ");
    expect(block).not.toContain("tool_19");
  });

  it("cues the tools a bot is shown that open with a use, in under 600 bytes", () => {
    const block = cued({});
    const names = [...block.matchAll(/\n([a-z_]+): /g)].map((match) => match[1]);
    expect(names).toEqual(["coordinate_bots", "start_thread", "attach_file", "app_settings"]);
    expect(block).toContain("\nattach_file: a finished thing to keep.");
    expect(block).not.toContain("state");
    expect(Buffer.byteLength(block, "utf8")).toBeLessThan(600);
  });
});
