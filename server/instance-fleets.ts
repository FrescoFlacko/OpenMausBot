// The engine instances a fresh install starts with. instanceConfigs (config.ts) copies every entry before it changes one.
import type { InstanceConfigMap } from "./contracts.ts";

export const DEFAULT_FLEET: InstanceConfigMap = {
  githubCopilot: { driver: "copilotAgent" },
};
