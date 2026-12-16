// Why every routine waits now (routine-holds.ts), on a Cloud home, read from two places: whether any AI of the owner's
// own can still run here (cloud-credit-moves.ts `away`, read with the engines), and whether the plan was cancelled (the
// Admin's signed request, routes/cloud-signed.ts). What was last read is kept in routine-holds.json, so a restart neither
// frees nor pauses anything before the engines are read again. A cause that begins and pauses routines writes one quiet
// line in the owner's Chief's chat; nothing else is sent, so nobody who left is messaged.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { RoutineHoldCause } from "../../shared/routines.ts";
import { writeFileAtomic } from "../atomic.ts";
import type { RoutineManager } from "../routines.ts";
import { conversationLanguage, serverLine, type ServerLineKey } from "../server-lines.ts";
import type { Store } from "../store.ts";

/** The owner's one line when a cause begins and pauses routines. */
export const ROUTINE_HOLD_KEYS: Record<RoutineHoldCause, ServerLineKey> = {
  plan_cancelled: "server.routines.held.planCancelled",
  no_engine: "server.routines.held.noEngine",
  no_connections: "server.routines.held.noConnections",
};

interface Saved { away?: true; planCancelled?: true }

export interface RoutineHoldsHostDeps {
  dataDir: string;
  store: Pick<Store, "bots" | "appendMessage">;
  log?: (line: string) => void;
}

export function createRoutineHoldsHost(deps: RoutineHoldsHostDeps) {
  const file = join(deps.dataDir, "routine-holds.json");
  let saved: Saved = {};
  try {
    const raw = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
    saved = { ...(raw.away === true ? { away: true } : {}), ...(raw.planCancelled === true ? { planCancelled: true } : {}) };
  } catch { /* none kept yet */ }
  /** The routines, once index.ts has made them (`attach`): what is read before then waits for them. */
  let routines: Pick<RoutineManager, "holdFor"> | null = null;

  function save(next: Saved): boolean {
    if (JSON.stringify(next) === JSON.stringify(saved)) return false;
    saved = next;
    try { writeFileAtomic(file, JSON.stringify(saved), { mode: 0o600 }); }
    catch (error) { deps.log?.(`[routines] could not keep why routines wait (${error instanceof Error ? error.name : "error"})`); }
    return true;
  }

  function causes(): RoutineHoldCause[] {
    return [...(saved.planCancelled ? ["plan_cancelled" as const] : []), ...(saved.away ? ["no_engine" as const] : [])];
  }

  /** The owner's Chief: the place's own one, else the first made (a Team Cloud's founder's). */
  function tell(cause: RoutineHoldCause): void {
    const chief = deps.store.bots.filter((bot) => !bot.hidden && bot.chiefOfStaff)
      .sort((a, b) => Number(Boolean(b.defaultBot)) - Number(Boolean(a.defaultBot)) || a.createdAt - b.createdAt)[0];
    if (chief) {
      const line = serverLine(conversationLanguage(chief.threadId), ROUTINE_HOLD_KEYS[cause]);
      deps.store.appendMessage(chief.threadId, { role: "bot", kind: "activity", tool: { name: `notice: ${line}`, ok: true } });
    }
  }

  /** Never throws: it runs inside reading the engines, which must not fail for it. */
  function review(): void {
    if (!routines) return;
    try {
      for (const cause of routines.holdFor(causes())) tell(cause);
    } catch (error) {
      deps.log?.(`[routines] could not pause or resume routines (${error instanceof Error ? error.message : "error"})`);
    }
  }

  return {
    /** The routines are made: what was last read applies to them now. */
    attach(manager: Pick<RoutineManager, "holdFor">): void {
      routines = manager;
      review();
    },
    review,
    /** The engines were read: whether no AI of the owner's own can run here, for sure. */
    engines(away: boolean): void {
      save({ ...saved, away: away ? true : undefined });
      review();
    },
    /** The Admin's word on the plan: cancelled (routines pause), or renewing again (they turn back on). */
    plan(cancelled: boolean): void {
      save({ ...saved, planCancelled: cancelled ? true : undefined });
      review();
    },
    /** The causes holding routines now. */
    causes,
  };
}

export type RoutineHoldsHost = ReturnType<typeof createRoutineHoldsHost>;
