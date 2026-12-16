// A file read from inside the bot's own folders only: the path is resolved and re-checked with realpath containment, and
// the secret folder is never read.
import { type FileHandle, open, readlink, realpath, stat } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { inSecretFolder, SECRET_FILE_REFUSAL } from "./secret-folder.ts";

export class BotFileError extends Error {
  readonly status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

export const containedBy = (root: string, candidate: string) => {
  const suffix = relative(root, candidate);
  return suffix === "" || (suffix !== ".." && !suffix.startsWith(`..${sep}`) && !isAbsolute(suffix));
};

export async function canonicalRoots(roots: readonly string[]): Promise<string[]> {
  const found = await Promise.all(roots.map(async (root) => {
    try {
      const canonical = await realpath(root);
      return (await stat(canonical)).isDirectory() ? canonical : null;
    } catch {
      return null;
    }
  }));
  return found.filter((root): root is string => root !== null);
}

/** The canonical file or folder `requested` names (absolute, or relative to one of `roots`), inside one of `roots`. */
export async function containedSource(requested: string, roots: readonly string[]): Promise<string> {
  const trimmed = requested.trim();
  if (!trimmed) throw new BotFileError("path is required.");
  const allowed = await canonicalRoots(roots);
  const candidates = isAbsolute(trimmed) ? [resolve(trimmed)] : allowed.map((root) => resolve(root, trimmed));
  let outside = false;
  for (const candidate of candidates) {
    let target: string;
    try {
      target = await realpath(candidate);
    } catch {
      continue;
    }
    const root = allowed.find((each) => containedBy(each, target));
    if (root && inSecretFolder(target)) throw new BotFileError(SECRET_FILE_REFUSAL, 403);
    if (root) return target;
    outside = true;
  }
  if (outside) throw new BotFileError("Only files in your working folder can be read. Save the file there first.", 403);
  throw new BotFileError(`Nothing was found at ${trimmed}. Save the file in your working folder and pass its exact path.`, 404);
}

/** Where the open `handle` really is, as the Linux kernel names it: no folder swapped around the open can fake it. */
const openedPath = (handle: FileHandle) => readlink(`/proc/self/fd/${handle.fd}`).catch(() => null);

/** The file at `real`, read only when the file opened is inside `root`. On Linux the kernel names the opened file, so a
 * folder on the way swapped for a link before, during or after the open cannot hand over a file from elsewhere; other
 * systems check that the path still resolves inside `root` to the same file. Null when it moved. */
export async function readContained(real: string, root: string): Promise<Buffer | null> {
  const handle = await open(real, "r");
  try {
    const inside = (path: string | null): path is string => path !== null && containedBy(root, path) && !inSecretFolder(path);
    const kernel = await openedPath(handle);
    if (kernel !== null) return inside(kernel) ? await handle.readFile() : null;
    const [opened, now] = await Promise.all([handle.stat({ bigint: true }), realpath(real).catch(() => null)]);
    if (!inside(now)) return null;
    const there = await stat(now, { bigint: true });
    return there.dev === opened.dev && there.ino === opened.ino ? await handle.readFile() : null;
  } finally {
    await handle.close();
  }
}

/** The bot's own folders for a turn. */
export type BotFolders = () => Promise<{ roots: readonly string[] }>;

/** A file inside a bot's own folders: the `extract` tool's rule. */
export async function botFileSource(requested: string, folders: BotFolders): Promise<string> {
  return containedSource(requested, (await folders()).roots);
}
