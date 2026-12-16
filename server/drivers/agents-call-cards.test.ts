import { describe, expect, it, vi } from "vitest";

import { callTool, type ToolCallContext } from "./agents-call.ts";
import { availableTools, type CatalogProfile } from "./agents-catalog.ts";
import type { HarnessClient } from "./agents-client.ts";

const PROFILE: CatalogProfile = { skillAuthoring: false, chief: false, botId: "bot-scout" };

function harness(answer: { ok: boolean; status: number; body: Record<string, unknown> } = { ok: true, status: 201, body: { messageId: "m42" } }) {
  const api = vi.fn<HarnessClient["api"]>(async () => ({}));
  const apiResponse = vi.fn<HarnessClient["apiResponse"]>(async () => answer);
  const context: ToolCallContext = { botId: "bot-scout", threadId: "thread-scout", externalRuntime: false, client: { api, apiResponse } };
  return { api, apiResponse, context };
}

describe("show_draft in the catalog", () => {
  it("is offered right after attach_file to every bot that gets the agents catalog, with no read-only annotation", () => {
    for (const profile of [PROFILE, { ...PROFILE, chief: true, skillAuthoring: true }, { ...PROFILE, memoryEnabled: false }]) {
      const tools = availableTools(profile);
      const names = tools.map((tool) => tool.name);
      expect(names.slice(names.indexOf("attach_file"), names.indexOf("attach_file") + 2)).toEqual(["attach_file", "show_draft"]);
      expect(tools.find((tool) => tool.name === "show_draft")).not.toHaveProperty("annotations");
    }
  });
});

describe("show_draft", () => {
  it("posts the draft and tells the model the person's saved version is the one in the conversation", async () => {
    const { apiResponse, context } = harness({ ok: true, status: 201, body: { messageId: "m9" } });
    const result = await callTool("show_draft", { text: "We shipped it.", title: "Post", extra: true }, context);
    expect(apiResponse).toHaveBeenCalledWith("/api/internal/options-card", { method: "POST", body: JSON.stringify({ tool: "show_draft", text: "We shipped it.", title: "Post" }) });
    expect(result.text).toMatch(/^Shown as draft m9\. /);
    expect(result).not.toHaveProperty("isError");
  });

  it("refuses an empty draft without posting, and passes the server's refusal on", async () => {
    const empty = harness();
    expect(await callTool("show_draft", { text: " " }, empty.context)).toEqual({ text: "text: give the words to show.", isError: true });
    expect(empty.apiResponse).not.toHaveBeenCalled();
    const refused = harness({ ok: false, status: 400, body: { error: "text: too long." } });
    expect(await callTool("show_draft", { text: "hi" }, refused.context)).toEqual({ text: "text: too long.", isError: true });
  });
});
