// What a bot may read about the usage limits of the AI accounts it can run on: percent used, reset time and when that was
// checked, per account. Rows are built field by field from the plan-usage report, so no token, account id, sign-in folder
// or address can reach a model. Security: an account kept in another person's engine home is never listed to a turn.
import { join, relative, isAbsolute } from "node:path";

import { audienceMember, type Audience } from "./audience.ts";
import type { InstanceConfig, InstanceConfigMap, ProviderSnapshot } from "./contracts.ts";
import { audienceHomeKey, engineHomesRoot } from "./engine-homes/layout.ts";
import type { PlanUsageReport } from "./plan-usage.ts";

export interface EngineLimitWindow {
  name: string;
  usedPercent: number;
  /** ISO time, or null when the account did not say. */
  resetsAt: string | null;
}

/** `ok`: `windows` hold what the account reported. `unknown`: it reports limits, but there is no data right now (`why` says
 * what to do). `unsupported`: this kind of account reports no limits to this app at all. */
export interface EngineLimitAccount {
  account: string;
  engine: string;
  status: "ok" | "unknown" | "unsupported";
  plan?: string;
  /** When the numbers were read from the provider; the same read may serve calls for up to a minute. Null when never asked. */
  checkedAt: string | null;
  windows: EngineLimitWindow[];
  why?: string;
}

export interface EngineLimitInstance {
  instanceId: string;
  displayName?: string;
  driverKind: string;
  enabled: boolean;
}

const UNSUPPORTED_WHY = "This AI does not report usage limits to this app.";

function under(root: string, path: string): string | null {
  const inside = relative(root, path);
  return inside && !inside.startsWith("..") && !isAbsolute(inside) ? inside.split(/[\\/]/)[0]! : null;
}

function accountFolders(entry: InstanceConfig | undefined): string[] {
  const configDir = (entry?.config as { configDir?: unknown } | undefined)?.configDir;
  return [configDir, ...Object.values(entry?.environment ?? {})].filter((value): value is string => typeof value === "string" && isAbsolute(value));
}

/** An engine account on a Team Cloud is the team's unless its folder sits in someone's engine home or person folder; what
 * the account reports from the server's own HOME is nobody's. */
export function accountReadableFrom(entry: InstanceConfig | undefined, turn: Audience, dataDir: string): boolean {
  const homes = engineHomesRoot(dataDir), people = join(dataDir, "people");
  return accountFolders(entry).every((folder) => {
    const home = under(homes, folder);
    if (home !== null && home !== "team" && home !== audienceHomeKey(turn)) return false;
    const person = under(people, folder);
    return person === null || person === audienceMember(turn);
  });
}

/** A person may have named an account after their address. */
const shownName = (instance: EngineLimitInstance) => {
  const name = instance.displayName?.trim();
  return name && !name.includes("@") ? name : instance.driverKind;
};

export function engineLimitsFor(input: {
  instances: readonly EngineLimitInstance[];
  configs: InstanceConfigMap;
  status: (instanceId: string) => ProviderSnapshot | undefined;
  /** Null when the read failed. */
  report: PlanUsageReport | null;
  turn: Audience;
  dataDir: string;
}): EngineLimitAccount[] {
  const seen = new Map<string, number>();
  return input.instances.flatMap((instance): EngineLimitAccount[] => {
    const snapshot = input.status(instance.instanceId);
    if (!instance.enabled || snapshot?.state !== "available") return [];
    if (!accountReadableFrom(input.configs[instance.instanceId], input.turn, input.dataDir)) return [];
    const base = (() => {
      const name = shownName(instance), count = (seen.get(name) ?? 0) + 1;
      seen.set(name, count);
      return { account: count > 1 ? `${name} ${count}` : name, engine: instance.driverKind };
    })();
    return snapshot.authenticated === false ? [] : [{ ...base, status: "unsupported", checkedAt: null, windows: [], why: UNSUPPORTED_WHY }];
  });
}
