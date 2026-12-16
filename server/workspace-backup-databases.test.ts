// The databases a full backup carries are taken whole, as the server would read them: every SQLite database by the
// snapshot SQLite makes while a writer goes on.
import { createCipheriv, createHash, randomBytes, randomUUID, scryptSync } from "node:crypto";
import { copyFileSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";

import { openRuntimeStore } from "./runtime/store.ts";
import { applyPendingWorkspaceRestore, commitPendingWorkspaceRestore, createWorkspaceBackup, MAX_WORKSPACE_BACKUP_BYTES, MAX_WORKSPACE_BACKUP_UPLOAD_BYTES, stageWorkspaceBackup } from "./workspace-backup.ts";
import { ONE_STEP, snapshotDatabases, tooLargeError } from "./workspace-backup-databases.ts";

const PASSWORD = "correct horse battery staple";
// Real encrypted backups: a few seconds here, much longer on the Windows runners.
const TIMEOUT_MS = 120_000;
const scratch: string[] = [];
// Windows keeps a just-closed file busy for a moment; rm retries EBUSY/EPERM.
afterEach(() => { for (const path of scratch.splice(0)) rmSync(path, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }); });
const directory = () => { const path = mkdtempSync(join(tmpdir(), "omb-backup-databases-")); scratch.push(path); return path; };

async function restored(backup: string): Promise<string> {
  const target = directory();
  const staged = await stageWorkspaceBackup(target, backup, { password: PASSWORD });
  commitPendingWorkspaceRestore(target, staged.id);
  expect(applyPendingWorkspaceRestore(target)).toMatchObject({ restored: true });
  return target;
}

const PAD = "x".repeat(2_000);
/** A database as the server keeps it: WAL mode, its rows still in the WAL, and a connection that goes on writing. */
function liveDatabase(path: string, schema: string, insert: string, rows: number) {
  const db = new DatabaseSync(path);
  db.exec("PRAGMA journal_mode = WAL");
  db.exec("PRAGMA wal_autocheckpoint = 0");
  db.exec(schema);
  const statement = db.prepare(insert);
  let next = 0;
  const write = () => { statement.run(next, PAD); next++; };
  db.exec("BEGIN");
  for (let i = 0; i < rows; i++) write();
  db.exec("COMMIT");
  return { db, write, written: () => next };
}

/** The rows a restored database holds: whole (integrity), and every one from the first, none skipped. */
function rowsOf(path: string, sql: string): number {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    expect(db.prepare("PRAGMA integrity_check").get()).toEqual({ integrity_check: "ok" });
    const ids = db.prepare(sql).all().map((row) => Number(Object.values(row)[0]));
    expect(ids).toEqual(ids.map((_, i) => i));
    return ids.length;
  } finally { db.close(); }
}

describe("SQLite databases in a full backup", () => {
  it("snapshots in one step at a rate every Node takes: a positive Int32", async () => {
    expect(Number.isInteger(ONE_STEP) && ONE_STEP >= 1 && ONE_STEP <= 2 ** 31 - 1).toBe(true);
    const root = directory(), snapshot = directory();
    liveDatabase(join(root, "bursts.db"), "CREATE TABLE probe(i INTEGER PRIMARY KEY, pad TEXT)", "INSERT INTO probe VALUES (?, ?)", 20).db.close();
    await snapshotDatabases(root, snapshot);
    expect(rowsOf(join(snapshot, "bursts-snapshot.db"), "SELECT i FROM probe ORDER BY i")).toBe(20);
  });

  it("restores each database whole and complete while a writer goes on inserting into it", async () => {
    const source = directory();
    // A big file before the databases keeps the copy going while the writers write.
    mkdirSync(join(source, "attachments"));
    writeFileSync(join(source, "attachments", "big.bin"), Buffer.alloc(32 * 1024 * 1024, 0x5a));
    openRuntimeStore(join(source, "runtime.db")).close();
    const live = [
      liveDatabase(join(source, "messages.db"),
        "CREATE TABLE messages(thread_id TEXT, id INTEGER, text TEXT, json TEXT, PRIMARY KEY(thread_id, id)); CREATE TABLE thread_state(thread_id TEXT PRIMARY KEY, active_leaf_id TEXT)",
        "INSERT INTO messages VALUES ('thread', ?, ?, '{}')", 400),
      liveDatabase(join(source, "runtime.db"), "CREATE TABLE probe(i INTEGER PRIMARY KEY, pad TEXT)", "INSERT INTO probe VALUES (?, ?)", 400),
      liveDatabase(join(source, "bursts.db"), "CREATE TABLE probe(i INTEGER PRIMARY KEY, pad TEXT)", "INSERT INTO probe VALUES (?, ?)", 400),
    ];
    const before = live.map((database) => database.written());
    const writer = setInterval(() => { for (const database of live) database.write(); }, 1);
    let backup: string;
    try {
      backup = (await createWorkspaceBackup(source, { password: PASSWORD })).path;
    } finally {
      clearInterval(writer);
      for (const database of live) database.db.close();
    }
    expect(live.every((database, i) => database.written() > before[i]!)).toBe(true);
    const target = await restored(backup);
    const counts = [
      rowsOf(join(target, "messages.db"), "SELECT id FROM messages ORDER BY id"),
      rowsOf(join(target, "runtime.db"), "SELECT i FROM probe ORDER BY i"),
      rowsOf(join(target, "bursts.db"), "SELECT i FROM probe ORDER BY i"),
    ];
    counts.forEach((count, i) => expect(count).toBeGreaterThanOrEqual(before[i]!));
    // Each arrives as one file: no log of the source's beside it for SQLite to apply or drop.
    expect(readdirSync(target).filter((name) => /\.db-(?:wal|shm)$/.test(name))).toEqual([]);
  }, TIMEOUT_MS);
});

/** A backup as releases before this one made it (the same format): its SQLite databases copied raw, a WAL beside its
 * bursts database, and no Data tables. */
function legacyBackup(source: string, out: string): string {
  const stage = directory();
  const entries: Array<{ path: string; type: "file" | "directory"; size: number; mode: number; sha256?: string }> = [];
  const walk = (from: string, prefix = "") => {
    for (const name of readdirSync(from).sort()) {
      const path = prefix ? `${prefix}/${name}` : name;
      const full = join(from, name);
      if (lstatSync(full).isDirectory()) {
        entries.push({ path, type: "directory", size: 0, mode: 0o700 });
        mkdirSync(join(stage, "data", path), { recursive: true });
        walk(full, path);
      } else {
        const bytes = readFileSync(full);
        entries.push({ path, type: "file", size: bytes.length, mode: 0o600, sha256: createHash("sha256").update(bytes).digest("hex") });
        writeFileSync(join(stage, "data", path), bytes);
      }
    }
  };
  mkdirSync(join(stage, "data"));
  walk(source);
  const files = entries.filter((entry) => entry.type === "file");
  writeFileSync(join(stage, "manifest.json"), JSON.stringify({
    summary: { format: "openmaus.workspace-backup", version: 1, id: randomUUID(), createdAt: new Date().toISOString(), appVersion: "0.1.174",
      files: files.length, directories: entries.length - files.length, bytes: files.reduce((sum, entry) => sum + entry.size, 0),
      bots: 0, groups: 0, threads: 0, messages: 0, exclusions: [], warnings: [] },
    sourceDataDir: source, clientState: {}, entries,
  }));
  const tar = createRequire(import.meta.url)("tar") as typeof import("tar");
  const plain = join(out, "legacy.tar");
  tar.c({ cwd: stage, portable: true, strict: true, sync: true, file: plain }, ["manifest.json", "data"]);
  const salt = randomBytes(16), iv = randomBytes(12);
  const header = Buffer.concat([Buffer.from("OMB-WORKSPACE-1\n"), salt, iv]);
  const cipher = createCipheriv("aes-256-gcm", scryptSync(PASSWORD, salt, 32, { N: 131_072, r: 8, p: 1, maxmem: 256 * 1024 ** 2 }), iv);
  cipher.setAAD(header);
  const path = join(out, "legacy.ombbackup");
  writeFileSync(path, Buffer.concat([header, cipher.update(readFileSync(plain)), cipher.final(), cipher.getAuthTag()]));
  return path;
}

describe("the 50 GB limit", () => {
  it("is 50 GB, and the whole file stays under what one AES-256-GCM stream can encrypt", () => {
    expect(MAX_WORKSPACE_BACKUP_BYTES).toBe(50 * 1024 ** 3);
    // GCM's 32-bit block counter: at most 2^32 - 2 blocks of 16 bytes under one IV (NIST SP 800-38D).
    expect(MAX_WORKSPACE_BACKUP_UPLOAD_BYTES).toBeLessThan((2 ** 32 - 2) * 16);
  });

  it("says the workspace is over it", () => {
    expect(tooLargeError().message).toBe("The workspace exceeds the 50 GB backup limit.");
  });
});

describe("backups older releases made", () => {
  it("still restore: a raw bursts database and its WAL arrive as one database, and a backup without Data tables restores without them", async () => {
    const live = directory();
    const { db } = liveDatabase(join(live, "bursts.db"), "CREATE TABLE probe(i INTEGER PRIMARY KEY, pad TEXT)", "INSERT INTO probe VALUES (?, ?)", 50);
    const source = directory();
    try {
      // Taken as older releases took it: each file copied as it lay, the rows still in the WAL.
      for (const name of ["bursts.db", "bursts.db-wal", "bursts.db-shm"]) copyFileSync(join(live, name), join(source, name));
    } finally { db.close(); }
    mkdirSync(join(source, "bots", "b1"), { recursive: true });
    writeFileSync(join(source, "bots", "b1", "SOUL.md"), "Older soul.");
    writeFileSync(join(source, "notes.md"), "kept");
    const backup = legacyBackup(source, directory());
    const target = directory();
    // The destination's own Data tables and live burst log: the restore replaces them, and keeps them in its safety copy.
    mkdirSync(join(target, "bots", "b1"), { recursive: true });
    writeFileSync(join(target, "bots", "b1", "data.duckdb"), "destination tables");
    writeFileSync(join(target, "bursts.db-wal"), "destination log");
    const staged = await stageWorkspaceBackup(target, backup, { password: PASSWORD });
    commitPendingWorkspaceRestore(target, staged.id);
    const result = applyPendingWorkspaceRestore(target);
    expect(result).toMatchObject({ restored: true });
    expect(rowsOf(join(target, "bursts.db"), "SELECT i FROM probe ORDER BY i")).toBe(50);
    expect(readdirSync(target).filter((name) => name.startsWith("bursts.db")).sort()).toEqual(["bursts.db"]);
    expect(readFileSync(join(target, "notes.md"), "utf8")).toBe("kept");
    expect(readdirSync(join(target, "bots", "b1"))).toEqual(["SOUL.md"]);
    expect(readFileSync(join(result.safetyCopyPath!, "data", "bots", "b1", "data.duckdb"), "utf8")).toBe("destination tables");
  }, TIMEOUT_MS);

  it("refuses one whose bursts database is damaged with words a person can act on, changing nothing", async () => {
    const source = directory();
    writeFileSync(join(source, "bursts.db"), "not a database at all, but long enough to be read as a header by SQLite........");
    writeFileSync(join(source, "bursts.db-wal"), "nor a log");
    writeFileSync(join(source, "notes.md"), "kept");
    const backup = legacyBackup(source, directory());
    const target = directory();
    writeFileSync(join(target, "notes.md"), "here");
    const staged = await stageWorkspaceBackup(target, backup, { password: PASSWORD });
    expect(() => commitPendingWorkspaceRestore(target, staged.id)).toThrow(expect.objectContaining({ errorKey: "serverError.backup.legacyBursts",
      message: "This backup's swarm records (bursts.db) are damaged, so nothing was restored and nothing here changed. Make a new backup where it came from." }));
    expect(applyPendingWorkspaceRestore(target)).toEqual({ restored: false });
    expect(readFileSync(join(target, "notes.md"), "utf8")).toBe("here");
  }, TIMEOUT_MS);
});
