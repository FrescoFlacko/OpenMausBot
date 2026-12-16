import { describe, expect, it } from "vitest";

import { BUNDLED_THREAD_ROWS_FLAG, parseThreadRowsFlag, ThreadRowsFlagStore } from "./thread-rows/flag.ts";
import { threadRowsEnvOff, threadRowsSwitch } from "./thread-rows-switch.ts";

describe("the thread rows switch", () => {
  it("defaults to shadow in this stage, with no read mode", () => {
    expect(threadRowsSwitch({ env: {}, version: "0.1.197", remoteRowsOff: () => false })).toEqual({ mode: "shadow", source: "release default" });
    expect(threadRowsSwitch({ env: { OMB_THREAD_ROWS: "read" }, version: "0.1.197", remoteRowsOff: () => false }).mode).toBe("shadow");
  });
  it("the remote flag can only lower: it turns rows off for the versions it names, never on", () => {
    expect(threadRowsSwitch({ env: {}, version: "0.1.197", remoteRowsOff: (v) => v === "0.1.197" })).toEqual({ mode: "off", source: "remote flag" });
    expect(threadRowsSwitch({ env: {}, version: "0.1.198", remoteRowsOff: (v) => v === "0.1.197" }).mode).toBe("shadow");
    expect(threadRowsSwitch({ env: {}, version: "0.1.197", remoteRowsOff: () => { throw new Error("unreadable"); } }).mode, "a broken flag is no flag").toBe("shadow");
  });
  it("the environment is the local override, both ways", () => {
    expect(threadRowsSwitch({ env: { OMB_THREAD_ROWS: "off" }, version: "0.1.197", remoteRowsOff: () => false })).toEqual({ mode: "off", source: "environment" });
    expect(threadRowsSwitch({ env: { OMB_THREAD_ROWS: "shadow" }, version: "0.1.197", remoteRowsOff: () => true })).toEqual({ mode: "shadow", source: "environment" });
    // Off in the environment: the remote flag decides nothing, so a page's ask does not fetch it (routes/announcements.ts).
    expect([threadRowsEnvOff({ OMB_THREAD_ROWS: " OFF " }), threadRowsEnvOff({ OMB_THREAD_ROWS: "shadow" }), threadRowsEnvOff({})]).toEqual([true, false, false]);
  });
  it("is the bundled default, local only, and refuses a malformed flag", () => {
    expect(new ThreadRowsFlagStore().rowsOff("0.1.197")).toBe(false);
    expect(new ThreadRowsFlagStore({ bundled: { updatedAt: "2026-12-06T00:00:00Z", rowsOff: ["0.1.197"], flipHold: true } }).rowsOff("0.1.197")).toBe(true);
    expect(parseThreadRowsFlag({ updatedAt: "x", rowsOff: [] })).toMatchObject({ ok: false });
    expect(parseThreadRowsFlag({ updatedAt: "2026-12-06T00:00:00Z", rowsOff: ["0.1.197", 5] })).toMatchObject({ ok: true, value: { rowsOff: ["0.1.197"], flipHold: false }, skipped: ["rowsOff entry 5"] });
    expect(BUNDLED_THREAD_ROWS_FLAG.rowsOff).toEqual([]);
  });
});
