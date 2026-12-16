import { describe, expect, it } from "vitest";

import { isMcpBanner, mcpBannerFilter } from "./mcp-banner.ts";

function play(chunks: Array<string | [string, string | null]>) {
  const dropped: string[] = [];
  const filter = mcpBannerFilter((line) => dropped.push(line));
  let shown = "";
  for (const chunk of chunks) {
    const [text, messageId] = typeof chunk === "string" ? [chunk, null] : chunk;
    shown += filter.receive(text, messageId);
  }
  shown += filter.settle();
  return { shown, dropped };
}

const everyCut = (text: string, size: number) => text.match(new RegExp(`[^]{1,${size}}`, "g")) ?? [];

describe("isMcpBanner", () => {
  it.each([
    "⚠ MCP server \"drawio\" failed to connect: fetch failed",
    "⚠️ Failed to start MCP server github-mcp-server",
    "Warning: MCP server 'drawio' requires authentication",
    "Error: could not load MCP config from mcp-config.json",
    "[MCP] drawio: connection timed out",
    "MCP server drawio failed to start",
    "MCP server \"drawio\": failed to connect (401 Unauthorized)",
    "Some MCP servers failed to start: drawio",
    "2 MCP servers could not be started",
    "Failed to connect to MCP server drawio",
    "Could not start MCP server \"drawio\"",
    "Unable to load MCP servers from config",
    "Error connecting to MCP server https://mcp.draw.io/mcp",
  ])("drops %s", (line) => expect(isMcpBanner(line)).toBe(true));

  it.each([
    "MCP servers are small programs that give an agent extra tools.",
    "MCP server is a program that could expose tools to the model.",
    "⚠️ MCP servers can read your files, so only add ones you trust.",
    "Warning: this deletes the folder.",
    "Here is how to fix the MCP server that failed to start:",
    "Error handling in Go uses returned values.",
    "Sure! The MCP warning you saw comes from your config.",
  ])("keeps %s", (line) => expect(isMcpBanner(line)).toBe(false));
});

describe("mcpBannerFilter", () => {
  const banner = "⚠ MCP server \"drawio\" failed to connect: fetch failed";

  it("drops a warning and its blank lines that arrive with the reply in one chunk", () => {
    expect(play([`${banner}\n\nHello! How can I help?`])).toEqual({ shown: "Hello! How can I help?", dropped: [banner] });
  });

  it("drops a warning streamed before the reply in chunks of any size", () => {
    const stream = `${banner}\n\nWarning: MCP server 'github' requires authentication\n\nHello! How can I help?\n\nAsk me anything.`;
    for (const size of [1, 3, 7, 40, stream.length]) {
      expect(play(everyCut(stream, size)), `size ${size}`).toEqual({
        shown: "Hello! How can I help?\n\nAsk me anything.",
        dropped: [banner, "Warning: MCP server 'github' requires authentication"],
      });
    }
  });

  it("ends a warning line when the agent starts another message", () => {
    expect(play([[banner, "warning"], ["Hello!", "reply"]])).toEqual({ shown: "Hello!", dropped: [banner] });
  });

  it("drops a turn's text that was only a warning", () => {
    expect(play([banner])).toEqual({ shown: "", dropped: [banner] });
  });

  it("keeps a reply that talks about MCP, whole and unchanged", () => {
    const reply = "MCP servers are small programs.\n\nFailed to connect to MCP server drawio is what you saw.";
    for (const size of [1, 4, reply.length]) expect(play(everyCut(reply, size))).toEqual({ shown: reply, dropped: [] });
  });

  it("keeps a reply that opens like a warning but is not one", () => {
    const reply = "Error handling in Go uses returned values.\n";
    expect(play(everyCut(reply, 2))).toEqual({ shown: reply, dropped: [] });
  });

  it("keeps every warning-like line once the reply has started", () => {
    const reply = `Here you go.\n\n${banner}\n`;
    expect(play(everyCut(reply, 5))).toEqual({ shown: reply, dropped: [] });
  });

  it("keeps the reply's own leading blank lines when nothing was dropped", () => {
    expect(play(["\n\nHi"])).toEqual({ shown: "\n\nHi", dropped: [] });
  });

  it("streams an ordinary reply without holding it back", () => {
    const filter = mcpBannerFilter(() => {});
    expect(filter.receive("Hel", null)).toBe("Hel");
    expect(filter.receive("lo", null)).toBe("lo");
    expect(filter.settle()).toBe("");
  });
});
