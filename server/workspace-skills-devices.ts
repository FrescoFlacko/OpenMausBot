import type { SkillDeviceEntry } from "../shared/workspace-skills.ts";
import type { AppConfig } from "./config.ts";
import type { BotRecord } from "./store.ts";

export interface SkillDeviceSource {
  cfg?: AppConfig;
  localAvailable: boolean;
}

export function deviceIdsForBot(bot: Pick<BotRecord, "computer">, source: Pick<SkillDeviceSource, "localAvailable">): string[] {
  return bot.computer !== "off" && bot.computer !== "browser" && source.localAvailable ? ["local"] : [];
}

export function listSkillDevices(bots: ReadonlyArray<Pick<BotRecord, "id" | "computer" | "hidden">>, source: SkillDeviceSource): SkillDeviceEntry[] {
  if (!source.localAvailable) return [];
  return [{
    id: "local",
    label: source.cfg?.computerName?.trim() || "This computer",
    kind: "local",
    status: "online",
    botIds: bots.filter((b) => !b.hidden && deviceIdsForBot(b, source).includes("local")).map((b) => b.id),
    here: true,
  }];
}
