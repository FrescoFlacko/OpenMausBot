/** Security: an Office file is a zip whose parts can expand far past the download limit; a preview refuses one whose
 * parts unpack to more than this. */
export const OFFICE_EXPANDED_MAX_BYTES = 200 * 1024 * 1024;
/** Security: a zip listing more parts than this is refused before any part is read. */
export const OFFICE_MAX_ENTRIES = 20_000;
/** A viewer gives up on a worker that is still reading after this long. */
export const OFFICE_WORKER_BUDGET_MS = 30_000;

const END_RECORD = 0x06054b50;
const CENTRAL_ENTRY = 0x02014b50;
const LOCAL_ENTRY = 0x04034b50;
const ZIP64_MARK = 0xffffffff;

interface ZipEntry { method: number; compressedSize: number; declaredSize: number; localOffset: number }

function entriesAt(view: DataView, end: number): ZipEntry[] | null {
  if (end + 22 + view.getUint16(end + 20, true) !== view.byteLength) return null;
  if (view.getUint16(end + 4, true) !== 0 || view.getUint16(end + 6, true) !== 0) return null;
  const count = view.getUint16(end + 10, true);
  if (count !== view.getUint16(end + 8, true) || count > OFFICE_MAX_ENTRIES) return null;
  const directoryStart = view.getUint32(end + 16, true);
  const directoryEnd = directoryStart + view.getUint32(end + 12, true);
  if (directoryEnd > end) return null;
  const entries: ZipEntry[] = [];
  let at = directoryStart;
  for (let index = 0; index < count; index += 1) {
    if (at + 46 > directoryEnd || view.getUint32(at, true) !== CENTRAL_ENTRY) return null;
    entries.push({
      method: view.getUint16(at + 10, true),
      compressedSize: view.getUint32(at + 20, true),
      declaredSize: view.getUint32(at + 24, true),
      localOffset: view.getUint32(at + 42, true),
    });
    at += 46 + view.getUint16(at + 28, true) + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
  }
  // JSZip reads every central record in a row, so one past the counted records would reach a parser unchecked.
  if (at > directoryEnd || (at + 4 <= view.byteLength && view.getUint32(at, true) === CENTRAL_ENTRY)) return null;
  return entries;
}

/** The parts listed by the last end record whose comment, counts and directory all fit the file, so a stray end
 * signature inside a comment or a part cannot stand in for the real one; null when no end record fits. */
function zipEntries(bytes: Uint8Array): ZipEntry[] | null {
  if (bytes.length < 22) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const lowest = Math.max(0, bytes.length - 22 - 0xffff);
  for (let at = bytes.length - 22; at >= lowest; at -= 1) {
    if (view.getUint32(at, true) !== END_RECORD) continue;
    const entries = entriesAt(view, at);
    if (entries) return entries;
  }
  return null;
}

/** The total unpacked size the zip's central directory declares, or null when it is not a readable zip. A ZIP64 part
 * counts as over the limit rather than having its extra field read. */
export function zipExpandedSize(bytes: Uint8Array): number | null {
  const entries = zipEntries(bytes);
  if (!entries) return null;
  return entries.reduce((total, entry) => total + (entry.declaredSize === ZIP64_MARK ? OFFICE_EXPANDED_MAX_BYTES + 1 : entry.declaredSize), 0);
}

/** Throws "size" for a zip that declares more than the limit unpacked, "format" for one that is not a zip. */
export function assertOfficeZipFits(bytes: Uint8Array, limit = OFFICE_EXPANDED_MAX_BYTES): void {
  const size = zipExpandedSize(bytes);
  if (size === null) throw new Error("format");
  if (size > limit) throw new Error("size");
}

async function inflatedLength(data: Uint8Array, room: number): Promise<number> {
  const reader = new Blob([data.slice()]).stream().pipeThrough(new DecompressionStream("deflate-raw")).getReader();
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return total;
      total += value.byteLength;
      if (total > room) {
        await reader.cancel().catch(() => undefined);
        throw new Error("size");
      }
    }
  } catch (error) {
    throw new Error(error instanceof Error && error.message === "size" ? "size" : "format");
  }
}

/** Security: a part can declare a small size and still inflate far past it, and Mammoth holds a part's
 * whole output before they compare sizes. This inflates each part once, keeping only a running count, and throws
 * "size" as soon as the real unpacked total passes `limit`, or "format" for a zip that cannot be read. */
export async function assertOfficeZipInflates(bytes: Uint8Array, limit = OFFICE_EXPANDED_MAX_BYTES): Promise<void> {
  assertOfficeZipFits(bytes, limit);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let total = 0;
  for (const entry of zipEntries(bytes) ?? []) {
    const local = entry.localOffset;
    if (local + 30 > bytes.length || view.getUint32(local, true) !== LOCAL_ENTRY) throw new Error("format");
    // A reader may take the method and sizes from the local header, so both headers must agree on what is counted here.
    const localSize = view.getUint32(local + 18, true);
    if (view.getUint16(local + 8, true) !== entry.method || (localSize !== 0 && localSize !== entry.compressedSize)) throw new Error("format");
    const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
    if (entry.compressedSize === ZIP64_MARK || start + entry.compressedSize > bytes.length) throw new Error("format");
    const data = bytes.subarray(start, start + entry.compressedSize);
    if (entry.method === 0) total += data.length;
    else if (entry.method === 8) total += await inflatedLength(data, limit - total);
    else throw new Error("format");
    if (total > limit) throw new Error("size");
  }
}
