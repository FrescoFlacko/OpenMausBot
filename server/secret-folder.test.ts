// Every reader of a bot's workspace files leaves its private secret files alone: backups, moves to a Cloud or a team,
// Cloud Files, chat links and folders, attach_file, publish_page and the extract helper, and browser uploads.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";


import { listMessageFolder, openMessageFile } from "./message-file.ts";
import { SECRET_FILE_REFUSAL, SECRET_FOLDER } from "./secret-folder.ts";

let data = "";
let workspace = "";
let secret = "";

beforeEach(() => {
  data = mkdtempSync(join(tmpdir(), "omb-secret-folder-"));
  workspace = join(data, "workspaces", "atlas");
  mkdirSync(join(workspace, SECRET_FOLDER, "thread-1"), { recursive: true });
  secret = join(workspace, SECRET_FOLDER, "thread-1", "card-1");
  writeFileSync(secret, "sk_canary_secret");
  writeFileSync(join(workspace, "notes.txt"), "plain notes");
  writeFileSync(join(workspace, "index.html"), "<p>page</p>");
});
afterEach(() => rmSync(data, { recursive: true, force: true }));

describe("a bot's private secret files", () => {

  it("cannot be opened or listed through a chat link, which attach_file uses too", async () => {
    await expect(openMessageFile(pathToFileURL(secret).href, [workspace])).rejects.toMatchObject({ status: 403, message: SECRET_FILE_REFUSAL });
    await expect(openMessageFile(`${SECRET_FOLDER}/thread-1/card-1`, [workspace])).rejects.toMatchObject({ status: 403 });
    await expect(listMessageFolder(pathToFileURL(join(workspace, SECRET_FOLDER, "thread-1")).href, [workspace])).rejects.toMatchObject({ status: 403 });
    const opened = await openMessageFile(pathToFileURL(join(workspace, "notes.txt")).href, [workspace]);
    await opened.handle.close();
  });

});
