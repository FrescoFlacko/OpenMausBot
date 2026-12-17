// Whether a turn is the owner's own: only a turn the harness can prove acts for the owner (a conversation they
// started from their own admin-scoped device, a room member answering their own line there, or a routine they wrote or
// started by hand), in a conversation they opened that has never held anybody else's words, since a resumed session
// carries everything said in it. Webhooks, guests, work handed in from elsewhere and anything unprovable never can.
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readFileSync } from "node:fs";
import { z } from "zod";
import { writeFileAtomic } from "./atomic.ts";
import type { WorkOrigin } from "./peer-provenance.ts";
import type { RoutineRunTrigger } from "./routines.ts";

export type Card = { requestId?: string; answered?: string; answeredText?: string; dismissed?: boolean; autoApplied?: boolean; answeredBy?: { kind: string; person?: string } };
/** `ownerRoutineId`: the server's own tag on a routine run's prompt line, set only when that run was the owner's (index.ts). */
type Line = { id: string; role: string; peerAsk?: unknown; sender?: { id?: string }; card?: Card; automated?: boolean; ownerRoutineId?: string };

export type CheckBackWake = { id: string; ownerLine: string };

/** The check-back a request works for: a wake's own (`null`: a wake with none of its own, which never takes an earlier
 * one's), else the one `kept` from the same request it continues. */
export function requestCheckBack(own: CheckBackWake | null | undefined, kept: CheckBackWake | undefined): { checkBack?: CheckBackWake } {
  const checkBack = own === undefined ? kept : own;
  return checkBack ? { checkBack } : {};
}

export interface OwnerTurn {
  request: { messageId?: string; generations: ReadonlySet<string>; stopped?: boolean; automation?: RoutineRunTrigger; origin?: WorkOrigin;
    /** A check-back's wake, set by a turn that answered `ownerLine` and could use the lent computer then (host/check-backs.ts). */
    checkBack?: CheckBackWake } | undefined;
  generation: string;
  thread: readonly Line[];
  /** Whoever opened the conversation chose its title, so they must be the owner too. */
  starters?: readonly (string | undefined)[];
  /** Words someone else chose: a "post" webhook's payload, or a report of a routine the owner did not write. */
  reportsFromOthers?: boolean;
  /** A bot opened the conversation: with work another bot handed in, or with its own words from wherever it was. Those
   * words start the conversation's session, but they are no line in it. */
  botOpened?: boolean;
  /** A hand-off from a turn that could itself use the lent computer opened it, and nothing else has been handed in since
   * (`TaskOpenedBy.forOwner`): counts for the lent computer alone. */
  openedForOwner?: boolean;
  ownerPerson: (person: string | undefined) => boolean;
  cardAnswerer: (card: Card) => string | undefined;
  routineRun: () => RoutineRunOwnership | null;
  /** A routine still the owner's own: an earlier run's prompt line tagged with it (`ownerRoutineId`) is theirs too. */
  ownersRoutine?: (routineId: string) => boolean;
}

export type RoutineRunOwnership = { triggerSource: RoutineRunTrigger; ownerStarted: boolean; ownerAuthored: boolean };

/** A routine's run acts for the owner: one they wrote, never a webhook's or the API's, and by hand only when they started it. */
export function ownersRoutineRun(automation: RoutineRunTrigger | undefined, run: RoutineRunOwnership | null): boolean {
  return automation !== undefined && automation !== "webhook" && automation !== "api" && run !== null && run.triggerSource !== "webhook" &&
    run.ownerAuthored && (run.triggerSource !== "manual" || run.ownerStarted);
}

const personOf = (line: Line | undefined) => line?.role === "user" && !line.peerAsk ? line.sender?.id : undefined;

/** Security invariant: work handed on inherits the lent computer only from a turn that could itself use it when it handed
 * it on, recorded by the harness at that moment (HandedPeople, the origin's `lends`). So it never reaches further than
 * that turn already did, and only the owner's own line ever starts such a chain: a routine, a webhook or an unproven
 * hand-off has no such record. */
export function handedOnForOwner(turn: OwnerTurn): boolean {
  const origin = turn.request?.automation === undefined ? turn.request?.origin : undefined;
  return origin?.kind === "user" && origin.lends === true && turn.ownerPerson(origin.person);
}

/** This turn answers a line the owner wrote: no run of a routine or a webhook, and no line a bot handed in. */
export function answersOwnersLine(turn: OwnerTurn): boolean {
  const { request } = turn;
  if (!request?.messageId || request.stopped || request.automation !== undefined || !request.generations.has(turn.generation)) return false;
  return turn.ownerPerson(personOf(turn.thread.find((line) => line.id === request.messageId)));
}

export type OwnerTurnRefusal = "unproven" | "not-owner" | "someone-else";

/** Who may use the lent computer. */
export function ownerTurnRefusal(turn: OwnerTurn): OwnerTurnRefusal | null {
  return judgeOwnerTurn(turn, true);
}

/** Security invariant: everything else a turn gets for being the owner's (writing the bot's memory, the owner's phones, not
 * being watched for what it writes) takes the owner's own conversation: work handed on for them never counts. */
export function ownTurnRefusal(turn: OwnerTurn): OwnerTurnRefusal | null {
  return judgeOwnerTurn(turn, false);
}

function judgeOwnerTurn(turn: OwnerTurn, handOffsCount: boolean): OwnerTurnRefusal | null {
  const { request } = turn;
  if (!request || request.stopped || !request.generations.has(turn.generation)) return "unproven";
  // A hand-off carries its request with no line of the owner's, only the harness's record that it was handed on for them.
  const handed = handOffsCount && handedOnForOwner(turn);
  let owner = handed;
  if (!handed) {
    if (!request.messageId) return "unproven";
    const index = turn.thread.findIndex(line => line.id === request.messageId);
    if (index < 0) return "unproven";
    if (request.automation === undefined) {
      owner = turn.ownerPerson(personOf(turn.thread[index]));
    } else {
      owner = ownersRoutineRun(request.automation, turn.routineRun());
    }
  }
  if (!owner) return "not-owner";
  // A conversation someone else opened (and named) is theirs, whoever writes in it.
  if (turn.starters?.some((person) => person !== undefined && !turn.ownerPerson(person))) return "someone-else";
  if ((turn.botOpened && !(handOffsCount && turn.openedForOwner)) || turn.reportsFromOthers) return "someone-else";
  // No line (sent, queued, steered or handed in) and no card answer by anyone else, ever; a routine's own prompt names nobody.
  const clean = ownerOnlyConversation(turn.thread, turn.ownerPerson, turn.cardAnswerer,
    request.automation !== undefined ? request.messageId : undefined, turn.ownersRoutine);
  return clean ? null : "someone-else";
}

/** Every user line and every answered card is the owner's; the same test gates what feeds a turn on a Cloud home. */
export function ownerOnlyConversation(
  thread: readonly Line[],
  ownerPerson: (person: string | undefined) => boolean,
  cardAnswerer: (card: Card) => string | undefined,
  exempt?: string,
  ownersRoutine?: (routineId: string) => boolean,
): boolean {
  const owned = new Map<string, boolean>();
  return thread.every(line =>
    (line.role !== "user" || line.id === exempt || ownerPerson(personOf(line)) || ownersRoutineLine(line, ownersRoutine, owned)) &&
    (!answeredByPerson(line.card) || ownerPerson(cardAnswerer(line.card!))));
}

/** An earlier run's prompt line of a routine still the owner's, which the server tagged when that run was theirs; each
 * routine is looked up once per conversation (`owned`), as a kept conversation holds one such line per run. */
function ownersRoutineLine(line: Line, ownersRoutine: ((routineId: string) => boolean) | undefined, owned: Map<string, boolean>): boolean {
  const routineId = line.ownerRoutineId;
  if (!routineId || !line.automated || line.sender || line.peerAsk || !ownersRoutine) return false;
  if (!owned.has(routineId)) owned.set(routineId, ownersRoutine(routineId));
  return owned.get(routineId) === true;
}

/** The harness's own settlements (dismissed, unavailable, a bot's change applied on its own, or a question a bot decided)
 * carry nobody's words. */
export function answeredByPerson(card: Card | undefined): boolean {
  if (!card || card.answeredBy?.kind === "bot") return false;
  return (Boolean(card.answered) && card.answered !== "unavailable" && card.dismissed !== true && card.autoApplied !== true) || Boolean(card.answeredText);
}

type RoutineShape = {
  prompt?: string; target?: unknown; botId?: string; groupId?: string; attachments?: { id: string; path: string }[];
  schedule?: unknown; runOn?: string;
};

/** The scheduler never rewrites these fields, so any edit by someone else changes the fingerprint. */
export function routineFingerprint(routine: RoutineShape): string {
  const attachments = (routine.attachments ?? []).map(attachment => [attachment.id, attachment.path]);
  return createHash("sha256").update(JSON.stringify([
    routine.prompt ?? "", routine.target ?? null, routine.botId ?? "", routine.groupId ?? null, attachments,
    routine.schedule ?? null, routine.runOn ?? null,
  ])).digest("hex");
}

const authorsFile = z.object({
  version: z.literal(1),
  routines: z.record(z.string().max(128), z.string().regex(/^[a-f0-9]{64}$/)),
  writers: z.record(z.string().max(128), z.string().regex(/^p_[\w-]{22}$/)).optional(),
}).strict();

/** A missing or damaged file means none: it never grants anything by being absent. */
export function createRoutineAuthors(file: string) {
  let routines: Record<string, string> = {};
  let writers: Record<string, string> = {};
  try {
    if (existsSync(file)) {
      const stat = lstatSync(file);
      if (stat.isFile() && !stat.isSymbolicLink() && stat.size <= 1_000_000) {
        const parsed = authorsFile.parse(JSON.parse(readFileSync(file, "utf8")));
        routines = parsed.routines;
        writers = parsed.writers ?? {};
      }
    }
  } catch { routines = {}; writers = {}; }
  const save = () => writeFileAtomic(file, JSON.stringify({ version: 1, routines, writers }), { mode: 0o600 });
  return {
    record(id: string, routine: RoutineShape) { routines = { ...routines, [id]: routineFingerprint(routine) }; save(); },
    forget(id: string) { if (Object.hasOwn(routines, id)) { const next = { ...routines }; delete next[id]; routines = next; save(); } },
    /** Security invariant: what outside work wrote stays outside until a person saves it or their own turn changes it
     * (`byPerson`); any other bot's change never makes it nobody's. */
    wrote(id: string, person: string) { if (writers[id] !== person) { writers = { ...writers, [id]: person }; save(); } },
    writer(id: string): string | undefined { return Object.hasOwn(writers, id) ? writers[id] : undefined; },
    remove(id: string) {
      if (!Object.hasOwn(routines, id) && !Object.hasOwn(writers, id)) return;
      const nextRoutines = { ...routines }; delete nextRoutines[id]; routines = nextRoutines;
      const nextWriters = { ...writers }; delete nextWriters[id]; writers = nextWriters;
      save();
    },
    authored(id: string, routine: RoutineShape) { return Object.hasOwn(routines, id) && routines[id] === routineFingerprint(routine); },
    recorded(id: string): boolean { return Object.hasOwn(routines, id); },
    /** Writes the file even when nothing changed: its presence says records are being kept. */
    persist() { save(); },
    people(): Set<string> { return new Set(Object.values(writers)); },
    reassign(move: (person: string) => boolean, to: string): string[] {
      const moved: string[] = [];
      const next = { ...writers };
      for (const [id, person] of Object.entries(writers)) if (person !== to && move(person)) { next[id] = to; moved.push(id); }
      if (moved.length) { writers = next; save(); }
      return moved;
    },
  };
}
