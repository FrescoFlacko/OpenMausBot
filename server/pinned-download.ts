import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { pipeline } from "node:stream/promises";

const DOWNLOAD_TIMEOUT_MS = 20 * 60_000;

export interface DownloadProgress { received: number; total: number }

/** Streams `url` to `destination`, refusing any size but the pinned `bytes`; returns the file's sha256 in hex. */
export async function downloadArchive(
  url: string,
  destination: string,
  bytes: number,
  options: { fetchImpl?: typeof fetch; onProgress?: (progress: DownloadProgress) => void; timeoutMs?: number; label?: string } = {},
): Promise<string> {
  const what = options.label ?? "file";
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? DOWNLOAD_TIMEOUT_MS);
  timer.unref?.();
  const hash = createHash("sha256");
  let received = 0;
  try {
    const response = await (options.fetchImpl ?? fetch)(url, { redirect: "follow", signal: controller.signal });
    const body = response.body;
    if (!response.ok || !body) throw new Error(`the ${what} download failed (HTTP ${response.status})`);
    const declared = Number(response.headers.get("content-length") ?? NaN);
    if (Number.isFinite(declared) && declared !== bytes) throw new Error(`the ${what} download did not match its pinned size; nothing was installed`);
    const file = createWriteStream(destination, { mode: 0o600 });
    file.once("error", () => controller.abort());
    await pipeline(async function* () {
      for await (const chunk of body) {
        received += chunk.byteLength;
        if (received > bytes) throw new Error(`the ${what} download was larger than its pinned size; nothing was installed`);
        hash.update(chunk);
        yield chunk;
        options.onProgress?.({ received, total: bytes });
      }
    }, file);
  } catch (error) {
    controller.abort();
    throw error;
  } finally {
    clearTimeout(timer);
  }
  if (received !== bytes) throw new Error(`the ${what} download ended early; nothing was installed`);
  return hash.digest("hex");
}
