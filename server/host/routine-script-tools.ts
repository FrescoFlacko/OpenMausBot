// The tools a routine's script reaches, outside any conversation's turn. Security invariant: every call goes through the
// door the bot's own call goes through, as Skill Burger steps do (../skill-burger/executors.ts): an app call meets the
// connectors gate (grants, scopes, team rules) with a connectors capability, and a command runs as the bot in its box. The capabilities belong to a turn of the script
// run's own, on a thread no conversation has, opened at its first tool call and revoked when the run ends.
import { SHELL_TIMEOUT_MS, type BrowserStep, type ScriptTools } from "../routine-script.ts";
import type { Routine } from "../routines.ts";
import { createExecutors } from "../skill-burger/executors.ts";
import { publicFetch } from "./routine-script-fetch.ts";
import { scriptThreadId } from "../routine-script-thread.ts";
import { burgerTurn, type BurgerHostDeps } from "../skill-burger/turn-host.ts";

const OUTPUT_BYTES = 256 * 1024;
const NO_BROWSER = "This server has no browser for a routine's script. Return { send: { prompt } } to have the bot do it.";
const NO_VM = "A routine script runs commands in the bot's box only: where: \"vm\" needs a conversation's cloud computer. Return { send: { prompt } } to have the bot do it.";

/** The turn one script run works in. */
export interface ScriptRunTurn { botId: string; threadId: string; generation: string }

export interface RoutineScriptToolsDeps {
  port: number;
  /** Begins the capabilities of a script run's own turn on `threadId`, which no conversation has; its generation. */
  open(botId: string, threadId: string): string;
  /** Ends them, and whatever the turn held (the bot's browser). */
  close(turn: ScriptRunTurn): void;
  mint: BurgerHostDeps["mint"];
  browser: BurgerHostDeps["browser"];
  /** Where the bot's commands start. */
  folder(botId: string): string;
  /** The connected apps' toolkits, to tell which app a tool belongs to (routine-script-runner.ts). */
  toolkits?(): Promise<readonly string[]>;
  /** For tests: in place of the public-only fetch (routine-script-fetch.ts). */
  fetch?: ScriptTools["fetch"];
}

export { scriptThreadId } from "../routine-script-thread.ts";

export function createRoutineScriptTools(deps: RoutineScriptToolsDeps): (routine: Routine) => ScriptTools {
  return (routine) => {
    let turn: ScriptRunTurn | null = null;
    let host: ReturnType<typeof burgerTurn> | null = null;
    const opened = () => {
      if (!host) {
        turn = { botId: routine.botId, threadId: scriptThreadId(routine.id), generation: "" };
        turn.generation = deps.open(routine.botId, turn.threadId);
        host = burgerTurn({ port: deps.port, cwd: () => deps.folder(routine.botId), mint: deps.mint, browser: deps.browser, publish: () => {}, mayEditBurgers: () => false }, { ...turn }, undefined);
      }
      return host;
    };
    const executors = () => createExecutors({ botId: routine.botId, cwd: deps.folder(routine.botId), internal: (...args) => opened().internal(...args) });

    const browser: BrowserStep = async () => { throw new Error(NO_BROWSER); };

    return {
      async app({ app, tool, args, account, signal }) {
        const done = await executors().app({ app, tool, args, ...(account ? { account } : {}), signal, maxBytes: OUTPUT_BYTES });
        if (!done.ok) throw new Error(done.error);
        return done.output;
      },
      async shell({ command, cwd, where, signal }) {
        if (where === "vm") throw new Error(NO_VM);
        const limit = AbortSignal.any([signal, AbortSignal.timeout(SHELL_TIMEOUT_MS)]);
        const done = await executors().shell({ command, ...(cwd ? { cwd } : {}), env: {}, where: "bot", tool: "shell", signal: limit, maxBytes: OUTPUT_BYTES });
        return done.ok ? { ok: true, output: typeof done.output === "string" ? done.output : JSON.stringify(done.output) } : { ok: false, output: done.error };
      },
      browser,
      fetch: (input) => (deps.fetch ?? publicFetch)(input),
      ...(deps.toolkits ? { toolkits: deps.toolkits } : {}),
      close() {
        if (turn) deps.close(turn);
        turn = null; host = null;
      },
    };
  };
}
