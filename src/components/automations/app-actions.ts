// The automation actions with "Pause all" / "Resume all" added.
import { useState } from "react";

import type { Automation } from "@/lib/automations";
import { useAutomationActions } from "./actions";

/** What `busy` is while "Pause all" / "Resume all" writes: every switch waits for it. */
export const SET_ALL_BUSY = "toggle:all";

export type AutomationActions = ReturnType<typeof useAllAutomationActions>;

export function useAllAutomationActions() {
  const base = useAutomationActions();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState("");
  const attempt = async (key: string, work: () => Promise<unknown>) => {
    if (busy || base.busy) return false;
    setBusy(key);
    setError("");
    base.clearError();
    try { await work(); return true; }
    catch (failure) { setError(failure instanceof Error ? failure.message : String(failure)); return false; }
    finally { setBusy(null); }
  };
  /** Runs a schedule's or webhook's own action: an earlier "Pause all" refusal is no longer the latest word. */
  const handOn = <T>(action: () => T): T => {
    if (!base.busy) setError("");
    return action();
  };
  return {
    ...base,
    busy: busy ?? base.busy,
    error: error || base.error,
    setError: (message: string) => { setError(message); base.setError(message); },
    /** "Pause all" / "Resume all": turns each of `automations` on or off in turn, stopping at the first refusal.
     * Gives the ids it changed, so a refusal partway still says which ones it turned. */
    setAllEnabled: async (automations: readonly Automation[], enabled: boolean): Promise<string[]> => {
      const changed: string[] = [];
      await attempt(SET_ALL_BUSY, async () => {
        for (const automation of automations) {
          await base.setEnabled(automation, enabled);
          changed.push(automation.id);
        }
      });
      return changed;
    },
    toggle: (automation: Automation) => busy ? undefined : handOn(() => base.toggle(automation)),
    runNow: (automation: Automation) => handOn(() => base.runNow(automation)),
    copyAddress: (webhookId: string, replace?: boolean) => handOn(() => base.copyAddress(webhookId, replace)),
    cancelRun: (...args: Parameters<typeof base.cancelRun>) => handOn(() => base.cancelRun(...args)),
    remove: async (automation: Automation, question: string): Promise<boolean> => {
      if (!window.confirm(question)) return false;
      const removed = await handOn(() => base.removeConfirmed(automation));
      if (removed) setError("");
      return removed;
    },
  };
}
