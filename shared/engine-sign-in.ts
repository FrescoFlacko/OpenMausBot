// How an engine is connected, as Settings' provider card decides it: the card (src/components/EngineSetup.tsx) and what a
// bot reads in list_models (server/host/engine-hints.ts) ask the same question here, so the two never disagree.

/** The engine signs in only with an API key saved in the app. A company-managed engine is set up by its company. A
 * "custom" engine whose key is saved in Settings counts too, so its card stays to change the key. */
export function keyOnlyEngine(instance: {
  access?: string;
  managed?: unknown;
  install?: { settings?: string };
}): boolean {
  const savedKey = instance.access === "api" || (instance.access === "custom" && instance.install?.settings === "connections");
  return savedKey && !instance.managed;
}
