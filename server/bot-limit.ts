/** What a workspace at its bot limit answers: the limit, and what the person can do about it. */
export const botLimitRefusal = (max: number): string =>
  `This workspace already has ${max} bots, the most one workspace holds (bots in the archive count too). ` +
  "To add another, delete a bot you no longer need, or create the new bots in another workspace.";

/** The most bots one workspace holds: every Cloud plan's limit, and a self-hosted server's unless its operator raises
 * it with OMB_MAX_WORKSPACE_BOTS. The ceiling keeps a typo from inviting unbounded resource use. */
export const DEFAULT_MAX_WORKSPACE_BOTS = 100;
export const MAX_WORKSPACE_BOTS_CEILING = 10_000;

export interface WorkspaceBotLimit {
  limit: number;
  /** Why OMB_MAX_WORKSPACE_BOTS was set and not used, for one line in the server's log; null when it was used or unset. */
  ignored: string | null;
}

/** OMB_MAX_WORKSPACE_BOTS only raises the limit: a whole number from 100 to the ceiling; above the ceiling, the
 * ceiling. Anything else leaves 100. The limit is checked only when a bot is made, so a lower
 * limit than before never hides or removes a bot that already exists. */
export function workspaceBotLimit(env: NodeJS.ProcessEnv): WorkspaceBotLimit {
  const raw = env.OMB_MAX_WORKSPACE_BOTS?.trim();
  if (!raw) return { limit: DEFAULT_MAX_WORKSPACE_BOTS, ignored: null };
  const asked = /^\d+$/.test(raw) ? Number(raw) : NaN;
  if (!(asked >= DEFAULT_MAX_WORKSPACE_BOTS)) {
    return { limit: DEFAULT_MAX_WORKSPACE_BOTS, ignored: `OMB_MAX_WORKSPACE_BOTS must be a whole number from ${DEFAULT_MAX_WORKSPACE_BOTS} to ${MAX_WORKSPACE_BOTS_CEILING}; keeping ${DEFAULT_MAX_WORKSPACE_BOTS} bots` };
  }
  if (asked > MAX_WORKSPACE_BOTS_CEILING) {
    return { limit: MAX_WORKSPACE_BOTS_CEILING, ignored: `OMB_MAX_WORKSPACE_BOTS is above ${MAX_WORKSPACE_BOTS_CEILING}; using ${MAX_WORKSPACE_BOTS_CEILING} bots` };
  }
  return { limit: asked, ignored: null };
}
