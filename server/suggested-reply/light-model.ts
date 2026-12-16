import type { ModelCatalog } from "../contracts.ts";

/** The smallest model of the bot's own engine that a suggested reply runs on, and which of the engine's one-shot calls
 * takes it: `text` (a direct request) or `background` (a fresh tool-free engine process). */
export interface LightModel {
  model: string;
  call: "text" | "background";
}

export interface LightModelEngine {
  driverKind: string;
  models: ModelCatalog;
  quickModelsUsable?: () => boolean;
  generateText?: unknown;
  generateMemoryText?: unknown;
}

/** Null keeps suggested replies off: GitHub Copilot bills every prompt as a premium request, so a background
 * suggestion is never worth one. */
export function lightModelFor(_engine: LightModelEngine, _refused: ReadonlySet<string> = new Set()): LightModel | null {
  return null;
}
