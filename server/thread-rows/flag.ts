// The switch for thread rows (docs/design/threads-in-sqlite.md, section 4 (b), "Switch"). It names the versions that
// must run with rows off ("*" names every version), and holds every flip (stage d). It can only lower what a release
// does: it never turns rows on. The remote copy is gone: this server never downloads it, so the default below decides.
import { join } from "node:path";

export const THREAD_ROWS_FLAG_FILE = "thread-rows.json";
/** A list of versions and a flag: a few hundred bytes. */
export const THREAD_ROWS_FLAG_MAX_BYTES = 16 * 1024;

export type ThreadRowsFlag = { updatedAt: string; rowsOff: string[]; flipHold: boolean };

const VERSION = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/;

/** A flag's shape, or why it is refused. Unknown keys are ignored, so a later shape still reads. */
export function parseThreadRowsFlag(value: unknown): { ok: true; value: ThreadRowsFlag; skipped: string[] } | { ok: false; error: string } {
  if (!value || typeof value !== "object" || Array.isArray(value)) return { ok: false, error: "not an object" };
  const raw = value as Record<string, unknown>;
  if (typeof raw.updatedAt !== "string" || !Number.isFinite(Date.parse(raw.updatedAt))) return { ok: false, error: "updatedAt is not a date" };
  if (!Array.isArray(raw.rowsOff)) return { ok: false, error: "rowsOff is not a list" };
  const skipped: string[] = [];
  const rowsOff = raw.rowsOff.filter((entry): entry is string => {
    const ok = typeof entry === "string" && (entry === "*" || VERSION.test(entry));
    if (!ok) skipped.push(`rowsOff entry ${JSON.stringify(entry)}`);
    return ok;
  });
  return { ok: true, value: { updatedAt: raw.updatedAt, rowsOff, flipHold: raw.flipHold === true }, skipped };
}

/** The default the release ships with: no version held off, no flip held. */
export const BUNDLED_THREAD_ROWS_FLAG: ThreadRowsFlag = Object.freeze({ updatedAt: "2026-12-05T00:00:00Z", rowsOff: [], flipHold: false }) as ThreadRowsFlag;

export const threadRowsFlagCachePath = (dataDir: string): string => join(dataDir, "providers", "announcements", THREAD_ROWS_FLAG_FILE);

/** The flag, local only: it never fetches, so it is always the bundled default. */
export class ThreadRowsFlagStore {
  /** Always true: there is no remote copy to refresh. */
  readonly disabled = true;
  readonly #flag: ThreadRowsFlag;

  constructor(options: { bundled?: ThreadRowsFlag } = {}) {
    this.#flag = options.bundled ?? BUNDLED_THREAD_ROWS_FLAG;
  }

  current(): ThreadRowsFlag {
    return this.#flag;
  }

  ready(): Promise<ThreadRowsFlag> {
    return Promise.resolve(this.#flag);
  }

  refresh(): Promise<ThreadRowsFlag> {
    return Promise.resolve(this.#flag);
  }

  /** Whether the flag says this version runs with rows off. */
  rowsOff(version: string): boolean {
    const flag = this.current();
    return flag.rowsOff.includes("*") || flag.rowsOff.includes(version);
  }
}

let store: ThreadRowsFlagStore | undefined;

export function threadRowsFlagStore(): ThreadRowsFlagStore {
  return store ??= new ThreadRowsFlagStore();
}

/** Nothing to refresh: kept so callers stay unchanged. */
export function startThreadRowsFlagRefresh(_flag?: () => ThreadRowsFlagStore, _random?: () => number, _refreshed?: () => void): () => void {
  return stopThreadRowsFlagRefresh;
}

export function stopThreadRowsFlagRefresh(): void {}
