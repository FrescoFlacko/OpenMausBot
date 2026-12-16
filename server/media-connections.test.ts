import { expect, it } from "vitest";

import { connectionKey, connectionStatus, mediaKey } from "./media-connections.ts";

it("reads each connection's key from where it is saved, the Gemini key from voices before images", () => {
  const cfg = { openai: { key: " sk " }, openrouter: { key: "or" }, xai: { key: "x" }, modelgo: { key: "mg" }, tts: { geminiKey: "voice" }, imageGen: { geminiKey: "image" } };
  expect((["openai", "gemini", "openrouter", "xai", "modelgo"] as const).map((connection) => connectionKey(cfg, connection))).toEqual(["sk", "voice", "or", "x", "mg"]);
  expect(connectionKey({ tts: { geminiKey: " " }, imageGen: { geminiKey: "image" } }, "gemini")).toBe("image");
  expect(connectionKey({}, "openai")).toBe("");
});

it("uses a feature's own key before its connection's, and says which connections exist without the keys", () => {
  const cfg = { openai: { key: "connection-secret" }, own: "own-secret" };
  const source = { ownKey: (each: typeof cfg) => each.own, connection: "openai" as const };
  expect(mediaKey(cfg, source)).toBe("own-secret");
  expect(mediaKey({ ...cfg, own: " " }, source)).toBe("connection-secret");
  expect(mediaKey(cfg, {})).toBe("");
  expect(connectionStatus(cfg)).toEqual({ openai: true, gemini: false, openrouter: false, xai: false, modelgo: false });
});
