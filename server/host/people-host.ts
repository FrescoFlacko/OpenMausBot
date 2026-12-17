// Whose "About you" and profile a turn gets on a server several people sign in to. The server's one profile is the
// owner's; each signed-in member keeps an About me and a picture of their own (host/person-names.ts selfHostedMember).
import { type Audience, audienceMember, layerAudience, threadAudienceFrom } from "../audience.ts";
import { ABOUT_ME_MAX, createPeopleAbout, type PeopleAbout, type PersonProfilePatch } from "../people-about.ts";
import { answeredByPerson, type Card } from "../owner-turn.ts";
import { personKey } from "../person-key.ts";

export interface PeopleHostDeps {
  dataDir: string;
  store: { groupByThread(threadId: string): { id: string } | undefined };
  starters: { get(threadId: string): string | undefined };
  /** Keys that name no person. */
  markers: ReadonlySet<string>;
  selfHosted: {
    /** Whether this session is a member rather than the owner. */
    member(session: MemberSession): boolean;
    /** The name a member chose here (host/person-names.ts). */
    name(person: string): string | undefined;
    /** The person the server's profile names, by their key, or null when it names no address. A per-person record is
     * never deleted, so the owner is asked for by this and not inferred from a record's absence. */
    ownerKey(): string | null;
    /** The sign-in list's one admin, by their key, on a server nobody else signs in to, or null. */
    soleAdminKey?(): string | null;
    /** Whether this key is one of the server's own devices rather than a member: a live session of the server's own
     * person (no address, and not a guest or a pairing made for someone else). */
    ownDevice(person: string): boolean;
    /** This turn's own window: the line that began it, and the distinct people who have written from it onwards, each
     * by their key and null for the owner's. `unnamed` is a window whose first line names no sender and that nobody
     * else has joined, which is the server's own person. Null when the turn has no request line of its own. */
    turnWindow(threadId: string, generation: string): { unnamed: boolean; writers: ReadonlyArray<string | null> } | null;
  };
}

/** "You" for a member: their own name, picture and About you, and the address they signed in with. */
export interface MemberProfile { name: string; email: string; aboutMe: string; avatarUrl?: string }

type MemberSession = { id: string; email?: string };

/** A turn asking whose profile it gets: the person it acts for, or null, with the generation that names its window. */
export interface ProfileTurn { actor: string | null; generation: string }

export function createPeopleHost(deps: PeopleHostDeps) {
  const people: PeopleAbout = createPeopleAbout(deps.dataDir);
  const { selfHosted } = deps;
  const audienceOf = (threadId: string): Audience =>
    threadAudienceFrom({ room: deps.store.groupByThread(threadId)?.id, starter: deps.starters.get(threadId), markers: deps.markers });
  const claimed = (session: MemberSession) => session.email?.trim().toLowerCase() ?? "";
  /** A member, by their person key, once they are known here. Their record is written the first time the settings
   * screen reads their profile, so a turn can tell them from the owner without a session in hand. */
  const memberPerson = (session: MemberSession): string | null => {
    if (!selfHosted.member(session)) return null;
    const person = personKey(session);
    const email = claimed(session);
    if (people.profile(person).email !== email) people.saveProfile(person, { email });
    return person;
  };
  /** Whether a key is the server's own rather than a member's: the address the server's profile names, or one of its
   * own devices. Every key is the server's own while its profile names no address. */
  const ownersKey = (person: string): boolean => {
    const device = selfHosted.ownDevice(person);
    const owner = selfHosted.ownerKey();
    return owner === null || person === owner || person === selfHosted.soleAdminKey?.() || device;
  };
  /** The member whose own conversation this is: its recorded starter. Nobody for a room, for a conversation with no
   * recorded starter and for the owner's own. */
  const threadPerson = (threadId: string): string | null => {
    if (deps.store.groupByThread(threadId)) return null;
    const starter = deps.starters.get(threadId);
    return !starter || deps.markers.has(starter) || ownersKey(starter) ? null : starter;
  };
  /** Whose About me a turn gets: "server" is the server's one profile, a key is that member's own, and null is nobody's.
   * A turn that acts for no one person is answered from its own window, never the conversation's whole history. */
  const profilePersonFor = (threadId: string, turn: ProfileTurn): "server" | string | null => {
    if (turn.actor !== null) return deps.markers.has(turn.actor) || ownersKey(turn.actor) ? "server" : turn.actor;
    const window = selfHosted.turnWindow(threadId, turn.generation);
    if (window?.unnamed) return "server";
    if (!window?.writers.length) return threadPerson(threadId) ?? "server";
    const whose = new Set(window.writers.map((writer) => writer === null || ownersKey(writer) ? "server" : writer));
    if (whose.size !== 1) return null;
    const only = [...whose][0]!;
    return only === "server" ? "server" : deps.markers.has(only) ? null : only;
  };
  /** The member a memory layer belongs to, for the facts a turn saved into it; null for a bot's own folder, a room's
   * layer, a marker and the owner's. */
  const layerPerson = (layerOrBotId: string): string | null => {
    const person = audienceMember(layerAudience(layerOrBotId));
    return !person || deps.markers.has(person) || ownersKey(person) ? null : person;
  };
  /** Null for the owner, who keeps the server's one profile. */
  const ownProfile = (session: MemberSession): MemberProfile | null => {
    const person = memberPerson(session);
    if (!person) return null;
    const own = people.profile(person);
    return { name: selfHosted.name(person) ?? "", email: claimed(session), aboutMe: people.read(person), ...(own.avatarUrl ? { avatarUrl: own.avatarUrl } : {}) };
  };
  return {
    audienceOf,
    people,
    /** Whether this session has a profile of its own rather than the server's. */
    hasOwnProfile: (session: MemberSession): boolean => memberPerson(session) !== null,
    ownProfile,
    /** A member's own About me and picture, never the server's. The name they go by is kept in host/person-names.ts, so
     * this saves none. Null for the owner, whose save goes to the server's one profile. */
    saveOwnProfile(session: MemberSession, patch: Pick<PersonProfilePatch, "avatarUrl"> & { aboutMe?: string }): MemberProfile | null {
      const person = memberPerson(session);
      if (!person) return null;
      if (patch.avatarUrl !== undefined) people.saveProfile(person, { avatarUrl: patch.avatarUrl });
      if (patch.aboutMe !== undefined) people.write(person, patch.aboutMe);
      return ownProfile(session);
    },
    selfHostedThreadPerson: threadPerson,
    profilePersonFor,
    /** Captured facts about a member, into their own "About you"; null for every other layer, which sends the facts to
     * the server's one About me. */
    learnAbout(layerOrBotId: string, plan: (current: string) => { next: string; count: number } | null): number | "full" | null {
      const person = layerPerson(layerOrBotId);
      if (!person) return null;
      const planned = plan(people.read(person));
      if (!planned) return 0;
      // A member's own About me is kept to ABOUT_ME_MAX (people-about.ts), shorter than the plan's own limit: refuse a
      // longer one whole rather than have it cut on the way to disk.
      if (planned.next.trim().length > ABOUT_ME_MAX) return "full";
      people.write(person, planned.next);
      return planned.count;
    },
    /** "About the user" for a turn: a member's own in their own conversations, the server's profile otherwise. */
    profileFor<T extends { aboutMe?: string }>(threadId: string, serverProfile: T | undefined, turn?: ProfileTurn): T | { aboutMe: string; person?: string } | undefined {
      if (turn !== undefined) {
        const person = profilePersonFor(threadId, turn);
        if (person === "server") return serverProfile;
        if (person === null) return { aboutMe: "" };
        const name = selfHosted.name(person);
        return { aboutMe: people.read(person), ...(name ? { person: name } : {}) };
      }
      const member = threadPerson(threadId);
      if (!member) return serverProfile;
      const own = selfHosted.name(member);
      return { aboutMe: people.read(member), ...(own ? { person: own } : {}) };
    },
  };
}

export type PeopleHost = ReturnType<typeof createPeopleHost>;

type WindowLine = { at: number; role: string; peerAsk?: unknown; steered?: boolean; relayed?: boolean; sender?: { id?: string }; card?: Card };

/** Nobody's words joined a window since `since`: no line a person sent under their name or into a running turn, and no
 * answer of a person's to a card. */
export function nobodyJoinedSince(thread: readonly WindowLine[], since: number): boolean {
  return !thread.some((line) => line.at >= since && (
    (line.role === "user" && !line.peerAsk && (Boolean(line.sender?.id) || line.steered === true || line.relayed === true))
    || (answeredByPerson(line.card) && line.card!.answeredBy?.kind === "session" && line.card!.answeredBy.person !== "")));
}
