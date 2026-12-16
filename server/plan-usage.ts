// How much of a subscription's usage windows each engine has used. GitHub Copilot CLI (1.0.106) offers no usage
// reading to another app, so no instance is a plan account here and every report is empty; a refused turn still holds
// its engine (limit-resets.ts).
import type { InstanceConfigMap } from "./contracts.ts";
import type { EngineLimit } from "../shared/limit-reset.ts";

export type PlanDriver = EngineLimit["driver"];

export interface PlanWindow {
  available: boolean;
  remainingPercent: number | null;
  usedPercent: number | null;
  resetsAt: string | null;
  /** Whose allowance this window is when it is not the whole account's. */
  meter?: string;
}

/** Money in the provider's minor units: 4631 with exponent 2 is 46.31. */
export interface PlanSpend {
  usedMinor: number;
  limitMinor: number;
  currency: string;
  exponent: number;
}

export interface PlanExtra {
  label: string;
  remainingPercent: number;
  usedPercent: number;
  resetsAt: string | null;
  /** The amounts behind the percent, on a budget in money. */
  spend?: PlanSpend;
}

export interface PlanModelUsage {
  name: string;
  windows: PlanExtra[];
}

export interface PlanWindows {
  plan: string | null;
  fiveHour: PlanWindow;
  weekly: PlanWindow;
  extra: PlanExtra[];
  models: PlanModelUsage[];
}

export interface PlanProviderRow extends PlanWindows {
  id: string;
  name: string;
  driver: string;
  ok: boolean;
  error: string | null;
}

export interface PlanUsageReport {
  fetchedAt: string;
  providers: PlanProviderRow[];
}

export interface PlanAccount {
  id: string;
  name: string;
  driver: PlanDriver;
  environment: Record<string, string | undefined>;
}

export function planAccountsFromInstances(_instances: InstanceConfigMap): PlanAccount[] {
  return [];
}

export async function loadPlanUsage(input: { accounts: PlanAccount[]; refresh?: boolean; now?: number }): Promise<PlanUsageReport> {
  return { fetchedAt: new Date(input.now ?? Date.now()).toISOString(), providers: [] };
}
