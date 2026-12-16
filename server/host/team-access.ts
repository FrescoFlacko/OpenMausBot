// On a Team Cloud: whether a turn acts for an owner or admin, and which models a member's role tier allows.
import type { CloudTeam, TeamRole } from "../cloud-team.ts";
import { teamTierFor, tierAllowsModel } from "../team-tiers.ts";

export interface TeamAccessDeps {
  team: Pick<CloudTeam, "name"> | null;
  /** The member a turn acts for, or null. */
  requester(threadId: string, generation?: string): string | null;
  /** Whose conversation or routine a thread is, when no turn names a person. */
  conversationPerson?(threadId: string): string | null | undefined;
  roster(): ReadonlyArray<{ person: string; role: TeamRole }>;
}

export function createTeamAccess(deps: TeamAccessDeps) {
  const roleOf = (person: string): TeamRole | null => deps.roster().find((entry) => entry.person === person)?.role ?? null;
  const isAdmin = (person: string): boolean => { const role = roleOf(person); return role === "owner" || role === "admin"; };
  const actingFor = (threadId: string, generation?: string): string | null => (deps.team ? deps.requester(threadId, generation) : null);
  return {
    actsForAdmin(threadId: string, generation?: string): boolean {
      if (!deps.team) return true;
      const person = actingFor(threadId, generation);
      return person !== null && isAdmin(person);
    },
    /** Security: a member's role tier holds the models their turns may use. */
    tierModelRefusal(threadId: string, named: string | undefined, engine: { driverKind: string; name: string }, model: string | undefined): string | null {
      if (!deps.team) return null;
      const person = named ?? actingFor(threadId) ?? deps.conversationPerson?.(threadId) ?? null;
      if (tierAllowsModel(teamTierFor(person, isAdmin), engine.driverKind, model)) return null;
      return `${model ? `${engine.name} (${model})` : engine.name} isn't available to your role at ${deps.team.name}. Ask an admin, or choose another model for this bot.`;
    },
  };
}
