import { existsSync } from "node:fs";
import { join } from "node:path";

import { cloudHomeLendingRefusal, createCloudRoutineAuthors, type CloudLendingRefusal, type CloudLendingTurn } from "../cloud-lending.ts";
import { adoptExistingRoutines, desktopLendingTurn, desktopOwnerOffered } from "../desktop-owner.ts";
import { personKey } from "../person-key.ts";
import type { LoopbackTrust, RequestAuth } from "../request-auth.ts";
import type { Routine } from "../routines.ts";
import type { SessionRegistry } from "../sessions.ts";
import type { Store } from "../store.ts";

type Turn = { botId: string; threadId: string; generation: string };

/** Whoever works at this machine or holds an admin session. */
const DESKTOP_OWNER = "owner";

/** Why a turn is not the owner's own: a server several people share, a service-trust machine, or the lent-computer verdict. */
export type TurnOwnerRefusal = "shared" | "service" | CloudLendingRefusal | "memory-changed" | "memory-changed-here";

export interface TurnOwnerDeps {
  dataDir: string;
  /** A Team Cloud or a hosted workspace: several people share it, so no turn is one owner's. */
  shared: boolean;
  cloudHome: boolean;
  /** The Cloud home owner's key; null off a Cloud home. */
  cloudOwnerKey: string | null;
  loopbackTrust: LoopbackTrust;
  sharedMembership(): boolean;
  store: Pick<Store, "messagesFor">;
  sessions: Pick<SessionRegistry, "list">;
  routines(): { listRoutines(): Routine[]; routineHeld?(id: string): Readonly<Routine> | undefined } | null;
  ownerOrAdmin(auth: RequestAuth): boolean;
  /** The lent-Mac test on a Cloud home: null when the turn may use the owner's things. */
  cloudLendingRefusal(turn: Turn): CloudLendingRefusal | "memory-changed" | "memory-changed-here" | null;
  cloudLendingTurn(turn: Turn): CloudLendingTurn;
  /** The harness's record says this turn's work came from the user. */
  originIsUser(turn: Turn): boolean;
}

export type TurnOwner = ReturnType<typeof createTurnOwner>;

export function createTurnOwner(deps: TurnOwnerDeps) {
  const ownerRoutinesFile = join(deps.dataDir, "owner-routines.json");
  const routineRecordsExisted = existsSync(ownerRoutinesFile);
  /** Off a Cloud home: the routines the desktop owner wrote, so their runs and reports stay the owner's. */
  const routineAuthors = deps.cloudHome ? null : createCloudRoutineAuthors(ownerRoutinesFile);
  const desktopOwner = () => desktopOwnerOffered({ sharedMembership: deps.sharedMembership(), loopbackTrust: deps.loopbackTrust });

  /** The owner's key when the turn is the owner's own: on a Cloud home when the lent Mac would allow it; elsewhere the desktop owner's. */
  function turnOwner(turn: Turn): string | null {
    if (turnOwnerRefusal(turn) !== null) return null;
    return deps.cloudHome ? deps.cloudOwnerKey : DESKTOP_OWNER;
  }

  /** Null when the turn is the owner's own (turnOwner); otherwise why not. */
  function turnOwnerRefusal(turn: Turn): TurnOwnerRefusal | null {
    if (deps.shared) return "shared";
    if (deps.cloudHome) return deps.cloudLendingRefusal(turn);
    if (!desktopOwner()) return deps.sharedMembership() ? "shared" : "service";
    return desktopRefusal(turn, (session) => session.scopes.includes("admin"));
  }

  /** turnOwnerRefusal, naming the case where only devices signed in here for chat and approvals made the conversation
   * someone else's: for the refusal's words only, the turn stays refused. */
  function turnOwnerRefusalWords(turn: Turn): TurnOwnerRefusal | "chat-only-device" | null {
    const why = turnOwnerRefusal(turn);
    if (why !== "someone-else" || deps.shared || deps.cloudHome) return why;
    return desktopRefusal(turn, (session) => session.scopes.includes("admin") || mayBeOwnersDevice(session)) === null ? "chat-only-device" : why;
  }

  /** A chat-only device that may be the owner's own: never a guest's, a team member's or someone's email sign-in, so they
   * are not told to pair again with full access. */
  function mayBeOwnersDevice(session: ReturnType<TurnOwnerDeps["sessions"]["list"]>[number]): boolean {
    return session.audience !== "guest" && session.teamRole === undefined && !session.email;
  }

  function desktopRefusal(turn: Turn, counts: (session: ReturnType<TurnOwnerDeps["sessions"]["list"]>[number]) => boolean): TurnOwnerRefusal | null {
    const lending = desktopLendingTurn({ ...deps.cloudLendingTurn(turn), thread: deps.store.messagesFor(turn.threadId) }, {
      adminPersons: () => new Set(deps.sessions.list().filter(counts).map((session) => personKey(session))),
      originIsUser: () => deps.originIsUser(turn),
      ownerWrote: (id) => {
        const manager = deps.routines(), routine = manager?.routineHeld ? manager.routineHeld(id) : manager?.listRoutines().find((candidate) => candidate.id === id);
        return Boolean(routine && routineAuthors?.authored(routine.id, routine));
      },
    });
    return cloudHomeLendingRefusal(lending);
  }

  return {
    routineAuthors,
    turnOwner,
    turnOwnerRefusal,
    turnOwnerRefusalWords,
    /** Routines written before records were kept are the owner's on a single-person desktop: record them once. */
    adoptRoutines() {
      if (!routineAuthors) return;
      adoptExistingRoutines({
        recordsExisted: routineRecordsExisted, offered: desktopOwner(),
        otherPeople: deps.sessions.list().some((session) => !session.scopes.includes("admin")),
        routines: deps.routines()?.listRoutines() ?? [],
        record: (routine) => routineAuthors.record(routine.id, routine), persist: () => routineAuthors.persist(),
      });
    },
    /** Anyone else's edit makes the routine no longer the owner's; the owner's keeps or renews it. */
    routineEdited(auth: RequestAuth, routine: Routine, ownersAgain: boolean) {
      if (!routineAuthors) return;
      if (!deps.ownerOrAdmin(auth)) routineAuthors.forget(routine.id);
      else if (ownersAgain) routineAuthors.record(routine.id, routine);
    },
  };
}
