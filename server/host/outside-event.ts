import { eventOrigin, type WorkOrigin } from "../peer-provenance.ts";
import type { RoutineRun } from "../routines.ts";

/** An outside event started this run: every webhook-kind run but the follow-up of a wait a person's own turn set, which is
 * that person's work still. A wait with no such record (an older one, or one a turn that proved nothing set) stays outside. */
export const outsideEvent = (run: Pick<RoutineRun, "triggerSource" | "eventSource" | "waitSetBy">): boolean =>
  run.triggerSource === "webhook" && !(run.eventSource === "wait" && run.waitSetBy !== undefined);

export interface OutsideEventDeps {
  activeRun(threadId: string): RoutineRun | null;
  /** The origin of the request this conversation works on, as the harness recorded it when its turn started. */
  requestOrigin(threadId: string): WorkOrigin | undefined;
}

export function createOutsideEvents(deps: OutsideEventDeps) {
  const eventRun = (threadId: string): boolean => { const run = deps.activeRun(threadId); return run !== null && outsideEvent(run); };
  /** An outside event drove the work this conversation's turn is doing: its run, or the request that turn started with.
   * Asked while that turn runs: between turns the request is the one before. */
  const eventTurn = (threadId: string): boolean => eventRun(threadId) || eventOrigin(deps.requestOrigin(threadId));
  return { eventRun, eventTurn };
}
