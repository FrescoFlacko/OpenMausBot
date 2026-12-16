// Which engines make pictures with a tool of their own, under the person's own sign-in, with no picture provider set
// up in the app. Read from the engine's status, so the bot's instructions and the Images settings say the same thing.

/** What a signed-in engine instance reports about itself (the server's snapshot, the client's InstanceInfo). */
export interface EngineImageFacts {
  driverKind: string;
  access?: "subscription" | "custom" | "api";
  snapshot?: {
    state?: "available" | "unavailable";
    authenticated?: boolean;
    account?: { method?: "login" | "api-key" | "token" };
    billing?: "metered" | "subscription" | "local";
  };
}

/** An engine's own picture tool, by the name the engine gives it. */
export interface EngineImageTool {
  engine: string;
  /** The tool names the model sees. */
  tools: readonly string[];
}

/** GitHub Copilot CLI (1.0.106) has no picture tool of its own: every picture comes from generate_image. */
export function engineImageTool(_facts: EngineImageFacts): EngineImageTool | null {
  return null;
}

const NO_PICTURE_SIGN_INS: ReadonlySet<string> = new Set(["copilotAgent"]);

/** A signed-in subscription that makes no pictures by itself: a bot on it needs a picture provider in the app. */
export function signInWithoutPictures(facts: EngineImageFacts): boolean {
  const snapshot = facts.snapshot;
  if (facts.access === "api" || facts.access === "custom" || snapshot?.state === "unavailable" || snapshot?.authenticated !== true) return false;
  return NO_PICTURE_SIGN_INS.has(facts.driverKind);
}
