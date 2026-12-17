// Which turns are the owner's own, read from the harness's own records (server/owner-turn.ts decides). A room member turn
// acts for the person's line that started its run, for that turn generation alone, while the run lasts.
import { ownTurnRefusal, type OwnerTurn, type OwnerTurnRefusal, type RoutineRunOwnership } from "../owner-turn.ts";
import type { RoutineRun } from "../routines.ts";
import type { Message, Store } from "../store.ts";

/** A room run: the person's line it answers and the queued lines it joined. */
export type RoomRun = { requestMessageId?: string; cancelled: boolean; queuedQueueIds?: readonly string[] };

type Turn = { botId: string; threadId: string; generation: string };

export interface OwnerTurnsDeps {
  store: Pick<Store, "botByThread" | "groupByThread" | "messagesFor" | "taskByThread" | "setTaskOpenedBy">;
  /** The one-on-one request a conversation's turns answer (index.ts directRequestOwners). */
  directRequest(threadId: string): OwnerTurn["request"];
  threadStarter(threadId: string): string | undefined;
  ownerPerson(person: string | undefined): boolean;
  cardAnswerer: OwnerTurn["cardAnswerer"];
  activeRoutineRun(threadId: string): RoutineRun | null;
  ownerStartedRun(runId: string): boolean;
  routineRunIsOwners(run: RoutineRun, botId: string, threadId: string): boolean;
  /** The routine is still the owner's own (index.ts cloudRoutineIsOwners). */
  ownersRoutine(routineId: string): boolean;
}

export function createOwnerTurns(deps: OwnerTurnsDeps) {
  const { store } = deps;
  /** Each room member turn's generation, while its run lasts: the harness's own record of which line started it. */
  const roomTurnOperations = new Map<string, RoomRun>();

  /** A room member turn's request: the line its run answers, for this generation alone, stopped once the run is. */
  function roomTurnRequest(generation: string): OwnerTurn["request"] {
    const operation = roomTurnOperations.get(generation);
    return operation?.requestMessageId ? { messageId: operation.requestMessageId, generations: new Set([generation]), stopped: operation.cancelled } : undefined;
  }

  /** The routine run working in this conversation now, and how it stands with the owner. */
  function ownedRun(botId: string, threadId: string): { run: RoutineRun; ownership: RoutineRunOwnership } | null {
    const run = deps.activeRoutineRun(threadId);
    if (!run || run.threadId !== threadId || store.taskByThread(botId, threadId)?.routineRunId !== run.id) return null;
    return { run, ownership: {
      triggerSource: run.triggerSource ?? (run.manual ? "manual" : "schedule"),
      ownerStarted: deps.ownerStartedRun(run.id),
      ownerAuthored: deps.routineRunIsOwners(run, botId, threadId),
    } };
  }

  function ownerTurn(capability: Turn): OwnerTurn {
    return {
      request: store.groupByThread(capability.threadId) ? roomTurnRequest(capability.generation) : deps.directRequest(capability.threadId),
      generation: capability.generation,
      thread: store.messagesFor(capability.threadId),
      starters: threadStarters(capability.threadId),
      reportsFromOthers: store.messagesFor(capability.threadId).some(reportFromOthers),
      botOpened: botOpened(capability.threadId),
      openedForOwner: openedForOwner(capability.threadId),
      ownerPerson: deps.ownerPerson,
      cardAnswerer: deps.cardAnswerer,
      routineRun: () => ownedRun(capability.botId, capability.threadId)?.ownership ?? null,
      ownersRoutine: deps.ownersRoutine,
    };
  }

  /** What the owner's own turns get: work handed on for the owner does not count as the owner's. */
  function ownTurnRefusalFor(capability: Turn): OwnerTurnRefusal | null {
    return ownTurnRefusal(ownerTurn(capability));
  }

  /** A bot opened this conversation (a hand-off's work thread, one a bot started itself, a Chief's notices). */
  function botOpened(threadId: string): boolean {
    const bot = store.botByThread(threadId);
    return Boolean(bot && store.taskByThread(bot.id, threadId)?.openedBy);
  }

  /** Opened by a turn that was itself the owner's, with nothing handed in since but work from turns like it. */
  function openedForOwner(threadId: string): boolean {
    const bot = store.botByThread(threadId);
    return Boolean(bot && store.taskByThread(bot.id, threadId)?.openedBy?.forOwner);
  }

  /** Work handed into this conversation by a turn that was not the owner's: it no longer counts as the
   * owner's, whatever is handed in later. */
  function handedInUnproven(threadId: string): void {
    const bot = store.botByThread(threadId);
    const task = bot && store.taskByThread(bot.id, threadId);
    if (!bot || !task?.openedBy?.forOwner) return;
    const { forOwner: _cleared, ...openedBy } = task.openedBy;
    store.setTaskOpenedBy(bot.id, threadId, openedBy);
  }

  function threadStarters(threadId: string): (string | undefined)[] {
    const room = store.groupByThread(threadId);
    return [deps.threadStarter(threadId), ...(room && room.threadId !== threadId ? [deps.threadStarter(room.threadId)] : [])];
  }

  /** A webhook's post, or any routine's line: never the owner's own words. */
  function reportFromOthers(line: Message): boolean {
    return Boolean(line.webhookPost || (line.automation?.routineId ?? (line.kind === "routine.run" ? line.routineRun?.routineId : undefined)));
  }

  return {
    ownerTurn, threadStarters, botOpened, reportFromOthers, handedInUnproven, ownTurnRefusalFor,
    /** A room member turn of this run started: its generation acts for the line the run answers. */
    roomTurnStarted(generation: string, run: RoomRun): void { roomTurnOperations.set(generation, run); },
    /** The run ended: none of its turn generations act for anyone any more. */
    roomTurnEnded(run: RoomRun): void { for (const [generation, owner] of roomTurnOperations) if (owner === run) roomTurnOperations.delete(generation); },
    /** The run a room member turn generation belongs to, while it lasts. */
    roomRun: (generation: string): RoomRun | undefined => roomTurnOperations.get(generation),
  };
}
