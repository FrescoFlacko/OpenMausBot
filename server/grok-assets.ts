import { mkdirSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";

import type { GrokAssetsAnswer } from "../shared/grok-import.ts";
import { writeFileAtomic } from "./atomic.ts";
import { grokPageSlug, type MoveAsset } from "./grok-move-mcp.ts";
import { containedBy } from "./bot-folder-read.ts";
import type { Store } from "./store.ts";

export const GROK_FOLDER = "from-grok";
export const GROK_PAGE_FILE = "page.js";

export interface GrokAssetsHost {
  store: Pick<Store, "bot">;
  workspace(botId: string): string;
}

/** Security: a folder on the way may have been swapped for a link by the bot, so a file is written only where its
 * folder still resolves inside the bot's own. */
function writeInside(root: string, path: string, data: string | Uint8Array): boolean {
  const target = join(root, ...path.split("/"));
  mkdirSync(dirname(target), { recursive: true });
  if (!containedBy(root, realpathSync(dirname(target)))) return false;
  writeFileAtomic(target, data);
  return true;
}

export function importGrokAssets(host: GrokAssetsHost, botId: string, assets: readonly MoveAsset[]): GrokAssetsAnswer | null {
  const bot = host.store.bot(botId);
  if (!bot) return null;
  const answer: GrokAssetsAnswer = { pages: 0, files: 0, skipped: [] };
  if (!assets.length) return answer;
  const workspace = host.workspace(bot.id);
  mkdirSync(join(workspace, GROK_FOLDER), { recursive: true });
  const root = realpathSync(join(workspace, GROK_FOLDER));
  if (!containedBy(realpathSync(workspace), root)) return { ...answer, skipped: assets.map((asset) => (asset.kind === "page" ? asset.title : asset.path)) };

  for (const asset of assets) {
    if (asset.kind !== "file") continue;
    if (writeInside(root, asset.path, asset.data)) answer.files += 1;
    else answer.skipped.push(asset.path);
  }
  for (const asset of assets) {
    if (asset.kind !== "page") continue;
    if (writePage(root, asset)) answer.pages += 1;
    else answer.skipped.push(asset.title);
  }
  return answer;
}

type Page = Extract<MoveAsset, { kind: "page" }>;

function writePage(root: string, page: Page): boolean {
  const folder = `pages/${grokPageSlug(page.title)}`;
  const original = page.source && (/^\s*(?:import|export)\b/m.test(page.source) ? "source.canvas.tsx" : "source.md");
  return writeInside(root, `${folder}/${GROK_PAGE_FILE}`, page.page)
    && (!original || writeInside(root, `${folder}/${original}`, page.source!));
}
