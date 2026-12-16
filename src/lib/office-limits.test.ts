import { deflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { assertOfficeZipFits, assertOfficeZipInflates, zipExpandedSize } from "./office-limits";

/** A one-part zip whose central directory declares `declared` bytes unpacked, whatever `content` really inflates to. */
function zipOf(content: Uint8Array, declared = content.length, comment = new Uint8Array()): Uint8Array {
  const name = new TextEncoder().encode("word/document.xml");
  const packed = deflateRawSync(content);
  const local = new Uint8Array(30 + name.length + packed.length);
  const localView = new DataView(local.buffer);
  localView.setUint32(0, 0x04034b50, true);
  localView.setUint16(8, 8, true);
  localView.setUint32(18, packed.length, true);
  localView.setUint32(22, declared, true);
  localView.setUint16(26, name.length, true);
  local.set(name, 30);
  local.set(packed, 30 + name.length);
  const central = new Uint8Array(46 + name.length);
  const centralView = new DataView(central.buffer);
  centralView.setUint32(0, 0x02014b50, true);
  centralView.setUint16(10, 8, true);
  centralView.setUint32(20, packed.length, true);
  centralView.setUint32(24, declared, true);
  centralView.setUint16(28, name.length, true);
  centralView.setUint32(42, 0, true);
  central.set(name, 46);
  const end = new Uint8Array(22 + comment.length);
  const endView = new DataView(end.buffer);
  endView.setUint32(0, 0x06054b50, true);
  endView.setUint16(8, 1, true);
  endView.setUint16(10, 1, true);
  endView.setUint32(12, central.length, true);
  endView.setUint32(16, local.length, true);
  endView.setUint16(20, comment.length, true);
  end.set(comment, 22);
  const zip = new Uint8Array(local.length + central.length + end.length);
  zip.set(local, 0);
  zip.set(central, local.length);
  zip.set(end, local.length + central.length);
  return zip;
}

/** An honest one-part zip of `rows` lines of text, about 200 bytes each unpacked. */
function document(rows: number): Uint8Array {
  return zipOf(new TextEncoder().encode(Array.from({ length: rows }, (_, index) => `${index} ${"x".repeat(200)}\n`).join("")));
}

describe("office zip limits", () => {
  it("reads the unpacked size a zip declares", () => {
    const bytes = document(2000);
    const size = zipExpandedSize(bytes)!;
    expect(size).toBeGreaterThan(400_000);
    expect(size).toBeGreaterThan(bytes.length * 5);
  });

  it("refuses a small file that would unpack past the limit, and a file that is not a zip", () => {
    const bytes = document(2000);
    expect(() => assertOfficeZipFits(bytes, 100_000)).toThrow("size");
    expect(() => assertOfficeZipFits(bytes)).not.toThrow();
    expect(() => assertOfficeZipFits(new TextEncoder().encode("not a zip at all, just text"))).toThrow("format");
  });

  it("refuses a part that declares a small size but inflates past the limit, without holding its output", async () => {
    const bomb = zipOf(new Uint8Array(5_000_000), 10);
    expect(() => assertOfficeZipFits(bomb, 1_000_000)).not.toThrow();
    await expect(assertOfficeZipInflates(bomb, 1_000_000)).rejects.toThrow("size");
    await expect(assertOfficeZipInflates(zipOf(new Uint8Array(500_000)), 1_000_000)).resolves.toBeUndefined();
    await expect(assertOfficeZipInflates(document(2000))).resolves.toBeUndefined();
  });

  it("refuses a part whose deflate stream is broken, or a part that runs past the end of the file", async () => {
    const broken = zipOf(new TextEncoder().encode("hello ".repeat(1000)));
    broken.fill(0xff, 30 + 17, 30 + 17 + 8);
    await expect(assertOfficeZipInflates(broken)).rejects.toThrow("format");
    const short = zipOf(new TextEncoder().encode("hello"));
    const centralAt = 30 + 17 + new DataView(short.buffer).getUint32(18, true);
    new DataView(short.buffer).setUint32(centralAt + 20, 1_000_000, true);
    await expect(assertOfficeZipInflates(short)).rejects.toThrow("format");
  });

  it("refuses a central directory with more records than it counts, and a part whose two headers disagree", async () => {
    const zip = zipOf(new TextEncoder().encode("hello"));
    const centralAt = 30 + 17 + new DataView(zip.buffer).getUint32(18, true);
    const central = zip.slice(centralAt, centralAt + 46 + 17);
    const end = zip.slice(centralAt + central.length);
    const doubled = new Uint8Array(centralAt + central.length * 2 + end.length);
    doubled.set(zip.subarray(0, centralAt), 0);
    doubled.set(central, centralAt);
    doubled.set(central, centralAt + central.length);
    doubled.set(end, centralAt + central.length * 2);
    const view = new DataView(doubled.buffer);
    view.setUint32(doubled.length - 22 + 12, central.length * 2, true);
    expect(zipExpandedSize(doubled)).toBeNull();
    const mixed = zipOf(new TextEncoder().encode("hello"));
    new DataView(mixed.buffer).setUint16(8, 0, true);
    await expect(assertOfficeZipInflates(mixed)).rejects.toThrow("format");
  });

  it("finds the real end record when a comment holds a stray end signature, and refuses an end record that does not fit", () => {
    const stray = new Uint8Array(40);
    new DataView(stray.buffer).setUint32(4, 0x06054b50, true);
    new DataView(stray.buffer).setUint16(14, 0x7fff, true);
    const commented = zipOf(new TextEncoder().encode("hello"), 5, stray);
    expect(zipExpandedSize(commented)).toBe(5);
    const cut = zipOf(new TextEncoder().encode("hello")).slice(0, -1);
    expect(zipExpandedSize(cut)).toBeNull();
    const overlong = zipOf(new TextEncoder().encode("hello"));
    new DataView(overlong.buffer).setUint16(overlong.length - 22 + 10, 2, true);
    expect(zipExpandedSize(overlong)).toBeNull();
  });
});
