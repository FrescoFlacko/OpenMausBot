import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, lstatSync, mkdirSync, readdirSync, readlinkSync, rmSync, statSync, symlinkSync, unlinkSync } from "node:fs";
import { rm } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";

import { DATA_DIR } from "../../config.ts";
import { engineHomes } from "../../engine-homes/engine-homes.ts";

/** The home of model discovery, the sign-in probe and memory upkeep: no bot's sessions. */
export const COPILOT_CATALOG_HOME = "_catalog";
/** The home of a turn that names no bot. */
export const COPILOT_DEFAULT_BOT = "_default";
const OFF_TEAM_CLOUD = "local";

/** Copilot CLI 1.0.105 keeps its sessions, logs, caches, prompt history and process locks beside its login and
 * settings in COPILOT_HOME; only the login and settings are the person's, the rest stays each bot's own. */
const PER_PROCESS: readonly RegExp[] = [/^session-state$/, /^logs$/, /^cache$/, /^tmp$/, /^history/, /^command-history/, /\.lock$/i];

export const carriedFromHost = (name: string): boolean => !PER_PROCESS.some((pattern) => pattern.test(name));

/** The folder that holds the CLI's account and session state. */
export function copilotHome(env: Record<string, string | undefined>): string {
  return env.COPILOT_HOME || join((process.platform === "win32" ? env.USERPROFILE : env.HOME) || homedir(), ".copilot");
}

export function copilotHomesRoot(dataDir: string = DATA_DIR): string {
  return join(resolve(dataDir), "engine-homes", "copilot");
}

const SAFE_SEGMENT = /^(?!\.+$)[\w.-]{1,96}$/;
const segment = (id: string): string => SAFE_SEGMENT.test(id) ? id : createHash("sha256").update(id).digest("hex").slice(0, 32);

/** The COPILOT_HOME a bot's CLI runs in. On a Team Cloud each audience gets its own copy of a bot's home, so a
 * conversation's sessions never reach another's; `audience` defaults to the current one. */
export function copilotBotHomePath(botId: string, audience?: string, dataDir?: string): string {
  return join(copilotHomesRoot(dataDir), segment(audience ?? engineHomes.scope() ?? OFF_TEAM_CLOUD), segment(botId));
}


function linkTarget(path: string): string | undefined {
  try { return resolve(dirname(path), readlinkSync(path)); } catch { return undefined; }
}

function mtime(path: string): number {
  try { return statSync(path).mtimeMs; } catch { return 0; }
}

function carry(source: string, path: string): void {
  let directory: boolean;
  try { directory = statSync(source).isDirectory(); } catch { return; }
  let existing: ReturnType<typeof lstatSync> | undefined;
  try { existing = lstatSync(path); } catch {}
  if (existing?.isSymbolicLink()) {
    if (linkTarget(path) === source) return;
    unlinkSync(path);
  } else if (existing) {
    // A CLI that saves a setting by renaming a new file into place leaves the bot a copy; the newer one counts.
    if (existing.isDirectory() || existing.mtimeMs >= mtime(source)) return;
    rmSync(path, { force: true });
  }
  try {
    symlinkSync(source, path, directory ? "junction" : "file");
  } catch (error) {
    // Windows allows a file symlink only with Developer Mode or elevation.
    if (directory) throw error;
    copyFileSync(source, path);
    chmodSync(path, 0o600);
  }
}

/** Makes `home` (0700) and links into it each login and settings entry of the person's own Copilot home, so the bot runs
 * with the terminal's sign-in, MCP servers, skills and instructions; a link whose entry the host no longer has is removed. */
export function prepareCopilotHome(home: string, host: string): string {
  mkdirSync(home, { recursive: true, mode: 0o700 });
  if (process.platform !== "win32") chmodSync(home, 0o700);
  const source = resolve(host);
  if (source === resolve(home)) return home;
  let names: string[] = [];
  try { names = readdirSync(source); } catch {}
  const carried = new Set(names.filter(carriedFromHost));
  for (const name of carried) {
    try { carry(join(source, name), join(home, name)); } catch {}
  }
  for (const name of readdirSync(home)) {
    const path = join(home, name);
    if (!carried.has(name) && linkTarget(path) === join(source, name)) {
      try { unlinkSync(path); } catch {}
    }
  }
  return home;
}

/** What the links in `home` point at: a bot box binds them beside the home. */
export function copilotHomeLinks(home: string): string[] {
  let names: string[];
  try { names = readdirSync(home); } catch { return []; }
  return names.flatMap((name) => {
    const path = join(home, name);
    try { return lstatSync(path).isSymbolicLink() ? [linkTarget(path) ?? []].flat() : []; } catch { return []; }
  });
}

/** Deletes a bot's Copilot homes in every audience; the person's own files behind its links are untouched. */
export async function removeCopilotBotHome(botId: string, dataDir?: string): Promise<void> {
  const root = copilotHomesRoot(dataDir);
  let audiences: string[];
  try { audiences = readdirSync(root); } catch { return; }
  await Promise.all(audiences.map((audience) =>
    rm(join(root, audience, segment(botId)), { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })));
}
