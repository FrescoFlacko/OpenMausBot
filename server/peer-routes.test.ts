import { describe, expect, it } from "vitest";

import { peerRouteOnly } from "./peer-routes.ts";

describe("the peer routes a narrowed bearer may call", () => {
  it.each([
    ["GET", "/api/internal/agents"],
    ["GET", "/api/internal/assignment-status"],
    ["POST", "/api/internal/coordinate-bots"],
  ])("allow %s %s", (method, path) => {
    expect(peerRouteOnly(method, path)).toBe(true);
  });

  it.each([
    ["POST", "/api/internal/agents"],
    ["GET", "/api/internal/coordinate-bots"],
    ["POST", "/api/internal/create-bot"],
    ["POST", "/api/internal/memory"],
    ["POST", "/api/internal/request-credential"],
    ["POST", "/api/internal/app-settings"],
    ["GET", "/api/internal/room-targets"],
    ["POST", "/api/internal/post-to-room"],
    ["GET", "/api/internal/agents/extra"],
  ])("refuse %s %s", (method, path) => {
    expect(peerRouteOnly(method, path)).toBe(false);
  });
});
