import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { engineLimitFromUsage, LimitResetClock, nearLimitNote, UNNAMED_LIMIT_MS } from "./limit-resets.ts";
import type { RuntimeEvent } from "../shared/runtime-events.ts";
import { planAccountsFromInstances, type PlanProviderRow, type PlanUsageReport, type PlanWindow, type PlanWindows } from "./plan-usage.ts";

const NOW = Date.parse("2026-10-19T10:00:00Z");
const HOUR = 3_600_000;
/** Past this after its time, a hold is forgotten. */
const REFUSAL_GRACE_FOR_TEST = 10 * 60_000 + 1;
const iso = (at: number) => new Date(at).toISOString();

/** A plan-usage row for one driver, named as the usage panel names it. */
function row(id: string, driver: PlanProviderRow["driver"], windows: PlanWindows): PlanProviderRow {
  const name = driver === "claude" ? "Claude" : driver === "codex" ? "Codex" : driver === "opencode" ? "OpenCode" : "Grok";
  return { id, name, driver, ok: true, error: null, ...windows };
}
/** A window as the usage panel reads it: how full, and when it resets. */
const open = ([used, resetsAt]: [number, number | null]): PlanWindow => ({ available: true, usedPercent: used, remainingPercent: 100 - used, resetsAt: resetsAt === null ? null : iso(resetsAt) });
const closed: PlanWindow = { available: false, usedPercent: null, remainingPercent: null, resetsAt: null };
const windows = (fiveHour: PlanWindow, weekly: PlanWindow): PlanWindows => ({ plan: null, fiveHour, weekly, extra: [], models: [] });
const claude = (fiveHour: [number, number | null], weekly: [number, number | null]) => row("claude", "claude", windows(open(fiveHour), open(weekly)));
const codex = (primary: [number, number], secondary: [number, number]) => row("codex", "codex", windows(open(primary), open(secondary)));
const report = (...providers: PlanProviderRow[]): PlanUsageReport => ({ fetchedAt: iso(NOW), providers });

describe("an account's usage", () => {
  it("reaches the app's limits beside the other engines", () => {
    const accounts = planAccountsFromInstances({ claude: { driver: "claudeAgent" }, codex: { driver: "codex" } });
    const instance = new LimitResetClock({ accounts: () => accounts, now: () => NOW });
    instance.noteUsage(report(claude([38, NOW + 2 * HOUR], [12, NOW + 50 * HOUR]), codex([20, NOW + HOUR], [5, NOW + 90 * HOUR])));
    expect(instance.report().engines.map((limit) => [limit.engine, limit.usedPercent])).toEqual([["claude", 38], ["codex", 20]]);
  });

});

describe("engineLimitFromUsage", () => {
  it("takes Claude's fullest window and its reset when nothing is at the limit", () => {
    expect(engineLimitFromUsage(claude([92, NOW + 2 * HOUR], [40, NOW + 50 * HOUR]))).toEqual({
      engine: "claude", name: "Claude", driver: "claude", window: "5-hour", usedPercent: 92, resetsAt: NOW + 2 * HOUR, blocked: false,
      windows: [{ window: "5-hour", usedPercent: 92, resetsAt: NOW + 2 * HOUR }, { window: "weekly", usedPercent: 40, resetsAt: NOW + 50 * HOUR }],
    });
    expect(engineLimitFromUsage(claude([10, NOW + 2 * HOUR], [95, NOW + 50 * HOUR]))).toMatchObject({ window: "weekly", usedPercent: 95, resetsAt: NOW + 50 * HOUR });
  });


  it("waits for the latest reset of every window at its limit, and knows no time when one has none", () => {
    expect(engineLimitFromUsage(claude([100, NOW + 2 * HOUR], [60, NOW + 50 * HOUR]))).toMatchObject({ blocked: true, window: "5-hour", resetsAt: NOW + 2 * HOUR });
    expect(engineLimitFromUsage(claude([100, NOW + 2 * HOUR], [100, NOW + 50 * HOUR]))).toMatchObject({ blocked: true, window: "weekly", resetsAt: NOW + 50 * HOUR });
    expect(engineLimitFromUsage(claude([100, null], [20, NOW + 50 * HOUR]))).toMatchObject({ blocked: true, resetsAt: null });
  });


  it("reads Codex's primary and secondary windows by their length", () => {
    expect(engineLimitFromUsage(codex([100, NOW + HOUR], [50, NOW + 90 * HOUR]))).toMatchObject({
      engine: "codex", driver: "codex", blocked: true, window: "5-hour", resetsAt: Math.floor((NOW + HOUR) / 1000) * 1000,
    });
    expect(engineLimitFromUsage(codex([10, NOW + HOUR], [97, NOW + 90 * HOUR]))).toMatchObject({ blocked: false, window: "weekly", usedPercent: 97 });
  });



  it("has nothing to say for a row that could not be read, and no time for a row without windows", () => {
    expect(engineLimitFromUsage({ ...claude([1, NOW], [1, NOW]), ok: false, error: "Sign in again in Claude" })).toBeNull();
    expect(engineLimitFromUsage(row("claude", "claude", windows(closed, closed)))).toMatchObject({ usedPercent: null, resetsAt: null, blocked: false, windows: [] });
  });

  it("lists every window it read beside the one that decides, so the app can show both", () => {
    expect(engineLimitFromUsage(claude([100, NOW + 2 * HOUR], [60, NOW + 50 * HOUR]))?.windows).toEqual([
      { window: "5-hour", usedPercent: 100, resetsAt: NOW + 2 * HOUR }, { window: "weekly", usedPercent: 60, resetsAt: NOW + 50 * HOUR },
    ]);
    const weeklyOnly = row("claude", "claude", windows(closed, open([30, null])));
    expect(engineLimitFromUsage(weeklyOnly)).toMatchObject({ window: "weekly", windows: [{ window: "weekly", usedPercent: 30, resetsAt: null }] });
  });
});

describe("LimitResetClock", () => {
  const dirs: string[] = [];
  afterEach(() => {
    vi.useRealTimers();
    delete process.env.OMB_TEST_PLAN_USAGE_FILE;
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });
  const accounts = [{ id: "claude", name: "Claude", driver: "claude" as const, environment: {} }];
  const clock = (options: Partial<ConstructorParameters<typeof LimitResetClock>[0]> = {}) => {
    let now = NOW;
    const instance = new LimitResetClock({ accounts: () => accounts, now: () => now, ...options });
    return { instance, at: (next: number) => { now = next; } };
  };

  it("derives the reset from usage, and recomputes when usage moves it", () => {
    const changed = vi.fn();
    const { instance } = clock({ onChange: changed });
    expect(instance.resetAt("claude")).toBeNull();
    instance.noteUsage(report(claude([95, NOW + 2 * HOUR], [10, NOW + 90 * HOUR])));
    expect(instance.resetAt("claude")).toBe(NOW + 2 * HOUR);
    instance.noteUsage(report(claude([96, NOW + 3 * HOUR], [10, NOW + 90 * HOUR])));
    expect(instance.resetAt("claude")).toBe(NOW + 3 * HOUR);
    expect(changed).toHaveBeenCalledTimes(2);
  });

  it("trusts a refusal's own reset over the fullest window, unless usage shows a later window at its limit", () => {
    const { instance, at } = clock();
    instance.noteUsage(report(claude([80, NOW + 4 * HOUR], [60, NOW + 90 * HOUR])));
    instance.noteRefusal("claude", NOW + HOUR);
    expect(instance.resetAt("claude")).toBe(NOW + HOUR);
    expect(instance.blockedUntil("claude")).toBe(NOW + HOUR);
    instance.noteUsage(report(claude([100, NOW + HOUR], [100, NOW + 90 * HOUR])));
    expect(instance.resetAt("claude")).toBe(NOW + 90 * HOUR);
    at(NOW + 91 * HOUR);
    expect(instance.blockedUntil("claude")).toBeNull();
  });

  it("keeps a passed refusal briefly, then forgets it", () => {
    const { instance, at } = clock();
    instance.noteRefusal("claude", NOW + HOUR);
    at(NOW + HOUR + 60_000);
    expect(instance.blockedUntil("claude")).toBeNull();
    expect(instance.resetAt("claude")).toBe(NOW + HOUR);
    at(NOW + 2 * HOUR);
    expect(instance.resetAt("claude")).toBeNull();
  });


  it("ignores a refusal that names no engine, no time or a time already past", () => {
    const { instance } = clock();
    instance.noteRefusal(undefined, NOW + HOUR);
    instance.noteRefusal("claude", undefined);
    instance.noteRefusal("claude", NOW - 1);
    expect(instance.report().engines).toEqual([]);
  });

  it("reports a refused engine as blocked even before its usage was read", () => {
    const { instance } = clock();
    instance.noteRefusal("claude", NOW + HOUR);
    expect(instance.report().engines).toEqual([expect.objectContaining({ engine: "claude", name: "Claude", blocked: true, usedPercent: 100, resetsAt: NOW + HOUR })]);
  });

  it("keeps every window it read while a refusal holds the engine", async () => {
    const { instance } = clock({ loadUsage: async () => report(claude([70, NOW + 2 * HOUR], [20, NOW + 90 * HOUR])) });
    await instance.refresh(true);
    instance.noteRefusal("claude", NOW + HOUR);
    expect(instance.limit("claude")).toMatchObject({ blocked: true, window: "5-hour", resetsAt: NOW + HOUR, windows: [
      { window: "5-hour", usedPercent: 70, resetsAt: NOW + 2 * HOUR }, { window: "weekly", usedPercent: 20, resetsAt: NOW + 90 * HOUR },
    ] });
  });

  it("reads usage at most once while it is fresh, and through the test fixture file when one is set", async () => {
    const load = vi.fn(async () => report(claude([50, NOW + HOUR], [5, NOW + 90 * HOUR])));
    const { instance, at } = clock({ loadUsage: load });
    await Promise.all([instance.ensureFresh(), instance.ensureFresh()]);
    await instance.ensureFresh();
    expect(load).toHaveBeenCalledTimes(1);
    at(NOW + 10 * 60_000);
    await instance.ensureFresh();
    expect(load).toHaveBeenCalledTimes(2);

    const dir = mkdtempSync(join(tmpdir(), "omb-limit-fixture-"));
    dirs.push(dir);
    process.env.OMB_TEST_PLAN_USAGE_FILE = join(dir, "usage.json");
    writeFileSync(process.env.OMB_TEST_PLAN_USAGE_FILE, JSON.stringify(report(claude([91, NOW + 5 * HOUR], [1, NOW + 90 * HOUR]))));
    const fixture = clock().instance;
    await fixture.refresh(true);
    expect(fixture.limit("claude")).toMatchObject({ usedPercent: 91, resetsAt: NOW + 5 * HOUR });
  });

  it("keeps the last reading through a failed read, for an hour at most and only until one of its windows resets", async () => {
    const failed: PlanProviderRow = { ...claude([0, null], [0, null]), ok: false, error: "Claude's usage could not be reached",
      fiveHour: { available: false, remainingPercent: null, usedPercent: null, resetsAt: null }, weekly: { available: false, remainingPercent: null, usedPercent: null, resetsAt: null } };
    let next = report(claude([38, NOW + 3 * HOUR], [12, NOW + 90 * HOUR]));
    const { instance, at } = clock({ loadUsage: async () => next });
    await instance.refresh(true);
    expect(instance.limit("claude")).toMatchObject({ usedPercent: 38 });
    expect(instance.limit("claude")?.checkedAt).toBeUndefined();

    next = report(failed);
    at(NOW + 10 * 60_000);
    await instance.refresh(true);
    expect(instance.report().checkedAt).toBe(NOW + 10 * 60_000);
    expect(instance.limit("claude")).toMatchObject({ usedPercent: 38, window: "5-hour", checkedAt: NOW, windows: [
      { window: "5-hour", usedPercent: 38, resetsAt: NOW + 3 * HOUR }, { window: "weekly", usedPercent: 12, resetsAt: NOW + 90 * HOUR },
    ] });
    at(NOW + HOUR);
    await instance.refresh(true);
    expect(instance.limit("claude")).toMatchObject({ usedPercent: 38, checkedAt: NOW });
    at(NOW + HOUR + 60_000);
    await instance.refresh(true);
    expect(instance.report().engines).toEqual([]);

    next = report(claude([100, NOW + 2 * HOUR], [12, NOW + 90 * HOUR]));
    await instance.refresh(true);
    expect(instance.limit("claude")).toMatchObject({ usedPercent: 100, blocked: true });
    expect(instance.blockedUntil("claude")).toBe(NOW + 2 * HOUR);
    next = report(failed);
    await instance.refresh(true);
    expect(instance.limit("claude")).toMatchObject({ usedPercent: 100, blocked: false, checkedAt: NOW + HOUR + 60_000 });
    // Shown only: a kept reading never holds the engine, as before.
    expect(instance.blockedUntil("claude")).toBeNull();
    next = report(failed);
    at(NOW + 2 * HOUR);
    await instance.refresh(true);
    expect(instance.report().engines).toEqual([]);
  });


  it("reads usage once an account is added after a refresh that had none", async () => {
    const load = vi.fn(async () => report(claude([50, NOW + HOUR], [5, NOW + 90 * HOUR])));
    let current: typeof accounts = [];
    const instance = new LimitResetClock({ accounts: () => current, now: () => NOW, loadUsage: load });
    await instance.refresh(true);
    current = accounts;
    await instance.refresh(true);
    expect(load).toHaveBeenCalledTimes(1);
  });

});



describe("nearLimitNote", () => {
  it("tells the turn when its engine is at 90% or more, with the reset", () => {
    const limit = engineLimitFromUsage(claude([92, Date.UTC(2026, 9, 19, 15, 40)], [10, NOW + 90 * HOUR]))!;
    expect(nearLimitNote(limit, "Claude", "UTC")).toBe(" Claude's usage limit is 92% used; it resets Mon 3:40 PM (UTC).");
    expect(nearLimitNote({ ...limit, usedPercent: 89 }, "Claude", "UTC")).toBe("");
    expect(nearLimitNote(undefined, "Claude", "UTC")).toBe("");
  });
});

describe("LimitResetClock and the turns that follow a refusal", () => {
  const accounts = [{ id: "claude", name: "Claude", driver: "claude" as const, environment: {} }];
  const base = { eventId: "e", provider: "claudeAgent", createdAt: "2026-10-19T10:00:00Z" };
  const started = (threadId: string) => ({ ...base, threadId, type: "turn.started" }) as RuntimeEvent;
  const refused = (threadId: string, limitResetsAt?: number) => ({ ...base, threadId, type: "runtime.error", message: "limit", ...(limitResetsAt ? { limitResetsAt } : {}) }) as RuntimeEvent;
  const completed = (threadId: string, ok: boolean) => ({ ...base, threadId, type: "turn.completed", ok }) as RuntimeEvent;
  const clock = (onChange = vi.fn()) => ({ onChange, instance: new LimitResetClock({ accounts: () => accounts, now: () => NOW, onChange }) });

  it("ends the hold when a later turn on the same engine works, even after the engine's turn map forgot it", () => {
    const { instance, onChange } = clock();
    instance.noteRuntimeEvent("claude", started("t1"));
    instance.noteRuntimeEvent(undefined, refused("t1", NOW + 11 * 24 * HOUR));
    instance.noteRuntimeEvent(undefined, completed("t1", false));
    expect(instance.blockedUntil("claude")).toBe(NOW + 11 * 24 * HOUR);
    onChange.mockClear();
    instance.noteRuntimeEvent("claude", started("t2"));
    instance.noteRuntimeEvent(undefined, completed("t2", true));
    expect(instance.blockedUntil("claude")).toBeNull();
    expect(instance.report().engines).toEqual([]);
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it("keeps the hold through a failed turn, a working turn on another engine, or a turn whose engine is unknown", () => {
    const { instance } = clock();
    instance.noteRuntimeEvent("claude", refused("t1", NOW + HOUR));
    instance.noteRuntimeEvent("claude", started("t2"));
    instance.noteRuntimeEvent(undefined, completed("t2", false));
    instance.noteRuntimeEvent("codex", started("t3"));
    instance.noteRuntimeEvent(undefined, completed("t3", true));
    instance.noteRuntimeEvent(undefined, completed("t4", true));
    expect(instance.blockedUntil("claude")).toBe(NOW + HOUR);
  });

  it("holds nothing for a refusal without an engine-wide reset", () => {
    const { instance } = clock();
    instance.noteRuntimeEvent("claude", started("t1"));
    instance.noteRuntimeEvent(undefined, refused("t1"));
    expect(instance.blockedUntil("claude")).toBeNull();
  });

  it("holds an engine an hour when its own limit names no reset, never showing that guess as a reset, until one is named or a turn works", () => {
    let now = NOW;
    const instance = new LimitResetClock({ accounts: () => accounts, now: () => now });
    const limited = (threadId: string) => ({ ...refused(threadId), limit: "engine" }) as RuntimeEvent;
    instance.noteRuntimeEvent("claude", started("t1"));
    instance.noteRuntimeEvent(undefined, limited("t1"));
    expect(instance.blockedUntil("claude")).toBe(NOW + UNNAMED_LIMIT_MS);
    expect(instance.resetAt("claude"), "a guess is no reset time").toBeNull();
    expect(instance.report().engines).toEqual([expect.objectContaining({ engine: "claude", blocked: true, resetsAt: null })]);
    instance.noteRefusal("claude", NOW + 3 * HOUR);
    expect(instance.resetAt("claude"), "a reset the engine names replaces the guess").toBe(NOW + 3 * HOUR);
    instance.noteLimit("claude", undefined);
    expect(instance.blockedUntil("claude"), "and a refusal naming none never shortens it").toBe(NOW + 3 * HOUR);
    instance.noteRuntimeEvent("claude", started("t2"));
    instance.noteRuntimeEvent(undefined, completed("t2", true));
    expect(instance.blockedUntil("claude")).toBeNull();

    instance.noteLimit("claude", undefined);
    now = NOW + UNNAMED_LIMIT_MS + 1;
    expect(instance.blockedUntil("claude"), "the guess runs out on its own").toBeNull();
  });

  it("keeps a refusal's hold through a restart, so a new conversation does not go to the limited engine first", () => {
    const dir = mkdtempSync(join(tmpdir(), "omb-limit-holds-"));
    try {
      const file = join(dir, "limit-holds.json");
      let now = NOW;
      const boot = () => new LimitResetClock({ accounts: () => accounts, now: () => now, file });
      const first = boot();
      first.noteRuntimeEvent("claude", started("t1"));
      first.noteRuntimeEvent(undefined, { ...refused("t1", NOW + 50 * HOUR), limit: "engine" } as RuntimeEvent);
      first.noteLimit("codex", undefined);
      now = NOW + 10 * 60_000;
      const restarted = boot();
      expect(restarted.blockedUntil("claude"), "the engine is still held after the restart").toBe(NOW + 50 * HOUR);
      expect(restarted.resetAt("claude")).toBe(NOW + 50 * HOUR);
      expect(restarted.blockedUntil("codex"), "a hold that named no reset keeps its re-check time").toBe(NOW + UNNAMED_LIMIT_MS);
      expect(restarted.resetAt("codex"), "and stays a guess").toBeNull();
      restarted.noteRuntimeEvent("claude", started("t2"));
      restarted.noteRuntimeEvent(undefined, completed("t2", true));
      expect(boot().blockedUntil("claude"), "a turn that worked ends it for good").toBeNull();
      now = NOW + UNNAMED_LIMIT_MS + REFUSAL_GRACE_FOR_TEST;
      expect(boot().blockedUntil("codex")).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("holds the engine until it is checked again when its refusal names a reset that already passed", () => {
    const { instance } = clock();
    instance.noteRuntimeEvent("claude", started("t1"));
    instance.noteRuntimeEvent(undefined, { ...refused("t1", NOW - 5 * 60_000), limit: "engine" } as RuntimeEvent);
    expect(instance.blockedUntil("claude")).toBe(NOW + UNNAMED_LIMIT_MS);
    expect(instance.resetAt("claude"), "a past time is no reset time").toBeNull();
  });

  it("ends a Codex hold once fresh usage shows room and no window resetting at the hold's time, as after a plan upgrade", () => {
    const codexAccounts = [{ id: "codex", name: "Codex", driver: "codex" as const, environment: {} }];
    const dir = mkdtempSync(join(tmpdir(), "omb-limit-holds-"));
    try {
      const file = join(dir, "limit-holds.json");
      const boot = () => new LimitResetClock({ accounts: () => codexAccounts, now: () => NOW, file });
      const first = boot();
      first.noteRefusal("codex", NOW + 23 * HOUR);
      first.noteUsage(report(codex([99, NOW + 2 * HOUR], [99, NOW + 23 * HOUR + 30_000])));
      expect(first.blockedUntil("codex"), "usage still showing the window that refused keeps the hold").toBe(NOW + 23 * HOUR);
      const restarted = boot();
      expect(restarted.blockedUntil("codex"), "the hold outlives a restart").toBe(NOW + 23 * HOUR);
      restarted.noteUsage(report(codex([3, NOW + 4 * HOUR], [8, NOW + 5 * 24 * HOUR])));
      expect(restarted.blockedUntil("codex")).toBeNull();
      expect(restarted.limit("codex")).toEqual(expect.objectContaining({ blocked: false, usedPercent: 8 }));
      expect(boot().blockedUntil("codex"), "and stays gone after the next restart").toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("keeps a Codex hold when the usage was read before the refusal, as a cached read can be", () => {
    const { instance } = clock();
    instance.noteRefusal("codex", NOW + 23 * HOUR);
    const room = codex([3, NOW + 4 * HOUR], [8, NOW + 5 * 24 * HOUR]);
    instance.noteUsage({ fetchedAt: iso(NOW - 30_000), providers: [room] });
    expect(instance.blockedUntil("codex"), "a read from before the refusal").toBe(NOW + 23 * HOUR);
    instance.noteUsage({ fetchedAt: iso(NOW), providers: [room] });
    expect(instance.blockedUntil("codex"), "a read from after it").toBeNull();
  });

  it("still ignores a usage read from before the refusal after a restart, including a hold saved without its start", () => {
    const dir = mkdtempSync(join(tmpdir(), "omb-limit-held-at-"));
    try {
      const file = join(dir, "limit-holds.json");
      let now = NOW;
      const codexAccounts = () => [{ id: "codex", name: "Codex", driver: "codex" as const, environment: {} }];
      const boot = () => new LimitResetClock({ accounts: codexAccounts, now: () => now, file });
      boot().noteRefusal("codex", NOW + 23 * HOUR);
      now = NOW + 5 * 60_000;
      const restarted = boot();
      const room = codex([3, NOW + 4 * HOUR], [8, NOW + 5 * 24 * HOUR]);
      restarted.noteUsage({ fetchedAt: iso(NOW - 30_000), providers: [room] });
      expect(restarted.blockedUntil("codex"), "a cached read from before the refusal").toBe(NOW + 23 * HOUR);
      restarted.noteUsage({ fetchedAt: iso(NOW + 30_000), providers: [room] });
      expect(restarted.blockedUntil("codex"), "a read from after it").toBeNull();
      // A file an earlier version wrote names no start: the hold counts from this start.
      writeFileSync(file, JSON.stringify({ codex: { until: NOW + 23 * HOUR, guessed: false } }));
      const legacy = boot();
      legacy.noteUsage({ fetchedAt: iso(NOW + 60_000), providers: [room] });
      expect(legacy.blockedUntil("codex"), "a read from before this start").toBe(NOW + 23 * HOUR);
      legacy.noteUsage({ fetchedAt: iso(now), providers: [room] });
      expect(legacy.blockedUntil("codex")).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("counts a Codex hold from its latest refusal, so a read between two refusals with the same reset does not end it", () => {
    let now = NOW;
    const instance = new LimitResetClock({ accounts: () => [{ id: "codex", name: "Codex", driver: "codex" as const, environment: {} }], now: () => now });
    instance.noteRefusal("codex", NOW + 23 * HOUR);
    now = NOW + 60_000;
    instance.noteRefusal("codex", NOW + 23 * HOUR);
    const room = codex([3, NOW + 4 * HOUR], [8, NOW + 5 * 24 * HOUR]);
    instance.noteUsage({ fetchedAt: iso(NOW + 30_000), providers: [room] });
    expect(instance.blockedUntil("codex"), "a read from before the second refusal").toBe(NOW + 23 * HOUR);
    instance.noteUsage({ fetchedAt: iso(NOW + 60_000), providers: [room] });
    expect(instance.blockedUntil("codex"), "a read from after it").toBeNull();
  });

  it("ends a Claude hold too once fresh usage shows room, but not while a window is still at its limit (emails 1a1c2500, 1a1c136d)", () => {
    const { instance } = clock();
    instance.noteRefusal("claude", NOW + 23 * HOUR);
    instance.noteUsage(report(claude([100, NOW + 2 * HOUR], [8, NOW + 5 * 24 * HOUR])));
    expect(instance.blockedUntil("claude"), "a window still full keeps it held").not.toBeNull();
    instance.noteUsage(report(claude([3, NOW + 4 * HOUR], [8, NOW + 5 * 24 * HOUR])));
    expect(instance.blockedUntil("claude")).toBeNull();
  });

  it("re-reads usage every few minutes while an engine is held and turns run, with nothing else waiting, and so ends a hold that reset early", async () => {
    vi.useFakeTimers({ now: NOW });
    let usage = report(claude([100, NOW + 23 * HOUR], [8, NOW + 5 * 24 * HOUR]));
    const loadUsage = vi.fn(async () => ({ ...usage, fetchedAt: iso(Date.now()) }));
    const instance = new LimitResetClock({ accounts: () => accounts, loadUsage, waiting: () => false });
    instance.start();
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(loadUsage, "nothing held, nothing waiting: no reads").not.toHaveBeenCalled();
    // A turn on Claude meets its limit: the home is in use.
    instance.noteRuntimeEvent("claude", { eventId: "e", provider: "claudeAgent", createdAt: iso(Date.now()), threadId: "t1", type: "runtime.error",
      message: "limit", limitResetsAt: Date.now() + 23 * HOUR } as RuntimeEvent);
    await vi.advanceTimersByTimeAsync(6_000);
    expect(instance.blockedUntil("claude"), "the read soon after the refusal still shows the full window").not.toBeNull();
    usage = report(claude([2, NOW + 5 * HOUR], [8, NOW + 5 * 24 * HOUR]));
    await vi.advanceTimersByTimeAsync(6 * 60_000);
    expect(instance.blockedUntil("claude")).toBeNull();
    instance.stop();
  });

  it("stops re-reading usage once the last hold ran out, a guessed one included", async () => {
    vi.useFakeTimers({ now: NOW });
    const loadUsage = vi.fn(async () => ({ ...report(claude([40, NOW + 3 * HOUR], [8, NOW + 5 * 24 * HOUR])), fetchedAt: iso(Date.now()) }));
    const instance = new LimitResetClock({ accounts: () => accounts, loadUsage, waiting: () => false });
    instance.start();
    instance.noteLimit("claude", undefined);
    await vi.advanceTimersByTimeAsync(6 * 60_000);
    expect(loadUsage, "a guessed hold is polled too").toHaveBeenCalled();
    // Nothing reads the hold meanwhile, so only the poll itself can notice it ran out.
    await vi.advanceTimersByTimeAsync(2 * HOUR);
    loadUsage.mockClear();
    await vi.advanceTimersByTimeAsync(30 * 60_000);
    expect(loadUsage).not.toHaveBeenCalled();
    expect(instance.blockedUntil("claude"), "the guessed hold ran out").toBeNull();
    instance.stop();
    vi.useRealTimers();
  });




  it("ends a hold at once on Try again now, saved across a restart, and a new refusal holds it again", () => {
    const dir = mkdtempSync(join(tmpdir(), "limit-release-"));
    try {
      const file = join(dir, "holds.json");
      const changed = vi.fn();
      const boot = () => new LimitResetClock({ accounts: () => accounts, now: () => NOW, file, onChange: changed });
      const instance = boot();
      expect(instance.release("claude"), "nothing held").toBe(false);
      instance.noteRefusal("claude", NOW + 23 * HOUR);
      expect(instance.limit("claude")?.held, "only a hold offers Try again now").toBe(true);
      changed.mockClear();
      expect(instance.release("claude")).toBe(true);
      expect(changed).toHaveBeenCalled();
      expect(instance.blockedUntil("claude")).toBeNull();
      expect(boot().blockedUntil("claude"), "still released after a restart").toBeNull();
      instance.noteRefusal("claude", NOW + 23 * HOUR);
      expect(instance.blockedUntil("claude")).toBe(NOW + 23 * HOUR);
      instance.stop();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("never holds the engine for one model's own limit", () => {
    const { instance } = clock();
    instance.noteRuntimeEvent("claude", { ...refused("t1", NOW + 50 * HOUR), limit: "model" } as RuntimeEvent);
    instance.noteRuntimeEvent("claude", { ...refused("t1"), limit: "credits" } as RuntimeEvent);
    expect(instance.blockedUntil("claude")).toBeNull();
    expect(instance.report().engines).toEqual([]);
  });

  it("tells the failovers when fresh usage ends a Codex refusal before its reset", () => {
    const codexAccounts = [{ id: "codex", name: "Codex", driver: "codex" as const, environment: {} }];
    const released: Array<[string, number]> = [];
    const instance = new LimitResetClock({ accounts: () => codexAccounts, now: () => NOW, onHoldReleased: (engine, heldUntil) => released.push([engine, heldUntil]) });
    instance.noteRefusal("codex", NOW + 23 * HOUR);
    instance.noteUsage(report(codex([99, NOW + 2 * HOUR], [99, NOW + 23 * HOUR + 30_000])));
    expect(released, "usage still showing the window that refused keeps the hold").toEqual([]);
    instance.noteUsage({ fetchedAt: iso(NOW - 30_000), providers: [codex([3, NOW + 4 * HOUR], [8, NOW + 5 * 24 * HOUR])] });
    expect(released, "a read from before the refusal says nothing").toEqual([]);
    instance.noteUsage(report(codex([3, NOW + 4 * HOUR], [8, NOW + 5 * 24 * HOUR])));
    expect(released).toEqual([["codex", NOW + 23 * HOUR]]);
    expect(instance.blockedUntil("codex")).toBeNull();
    instance.stop();
  });
  it("ends a hold once a window that refused is emptied early, though it keeps its reset time or names none, and not while it is still near its limit", () => {
    const weekly = NOW + 3 * 24 * HOUR;
    const held = (fiveHour: [number, number | null], week: [number, number | null]) => {
      const { instance } = clock();
      instance.noteRefusal("claude", weekly);
      instance.noteUsage(report(claude(fiveHour, week)));
      return instance.blockedUntil("claude");
    };
    expect(held([3, NOW + 4 * HOUR], [95, weekly]), "the window that refused, still near its limit").toBe(weekly);
    expect(held([3, NOW + 4 * HOUR], [0, weekly]), "the same window emptied by a reset used early").toBeNull();
    expect(held([0, null], [2, weekly + 60_000]), "an empty window with no reset yet").toBeNull();
    expect(held([95, null], [2, NOW + 6 * 24 * HOUR]), "a window near its limit with no reset named").toBe(weekly);
  });

  it("tells the failovers when Try again now or a turn that works ends a hold before its reset", () => {
    const released: Array<[string, number]> = [];
    const instance = new LimitResetClock({ accounts: () => accounts, now: () => NOW, onHoldReleased: (engine, heldUntil) => released.push([engine, heldUntil]) });
    instance.noteRefusal("claude", NOW + 3 * HOUR);
    expect(instance.release("claude")).toBe(true);
    instance.noteRefusal("claude", NOW + 4 * HOUR);
    instance.noteRuntimeEvent("claude", started("t1"));
    instance.noteRuntimeEvent(undefined, completed("t1", true));
    expect(released).toEqual([["claude", NOW + 3 * HOUR], ["claude", NOW + 4 * HOUR]]);
    expect(instance.blockedUntil("claude")).toBeNull();
    instance.stop();
  });

  it("shows room since a conversation moved only from usage read after the move, while nothing holds the engine", () => {
    let now = NOW;
    const instance = new LimitResetClock({ accounts: () => accounts, now: () => now });
    instance.noteRefusal("claude", NOW + 3 * HOUR);
    const room = claude([4, NOW + 4.5 * HOUR], [20, NOW + 5 * 24 * HOUR]);
    expect(instance.roomSince("claude", undefined, NOW), "never read").toBe(false);
    now = NOW + 6 * 60_000;
    instance.noteUsage({ fetchedAt: iso(NOW - 60_000), providers: [room] });
    expect(instance.roomSince("claude", undefined, NOW), "a cached read from before the move keeps the hold").toBe(false);
    instance.noteUsage({ fetchedAt: iso(now), providers: [room] });
    expect(instance.roomSince("claude", undefined, NOW)).toBe(true);
    expect(instance.roomSince("claude", undefined, now + 1), "a move after that read").toBe(false);
    instance.noteUsage({ fetchedAt: iso(now), providers: [claude([100, NOW + 4.5 * HOUR], [20, NOW + 5 * 24 * HOUR])] });
    expect(instance.roomSince("claude", undefined, NOW), "usage at its limit again").toBe(false);
    instance.stop();
  });

  it("stops ending a hold on usage once the engine refused again for the same reset, so a backup is not given up on every message", () => {
    let now = NOW;
    const instance = new LimitResetClock({ accounts: () => accounts, now: () => now });
    const room = () => ({ fetchedAt: iso(now), providers: [claude([4, NOW + 4.5 * HOUR], [20, NOW + 5 * 24 * HOUR])] });
    instance.noteRefusal("claude", NOW + 3 * HOUR);
    now += 60_000;
    instance.noteUsage(room());
    expect(instance.blockedUntil("claude"), "usage shows room: the hold ends").toBeNull();
    now += 60_000;
    instance.noteRefusal("claude", NOW + 3 * HOUR + 30_000);
    now += 60_000;
    instance.noteUsage(room());
    expect(instance.blockedUntil("claude"), "refused again for that reset: usage does not show this limit").toBe(NOW + 3 * HOUR + 30_000);
    expect(instance.roomSince("claude", undefined, NOW)).toBe(false);
    expect(instance.release("claude"), "Try again now still ends it").toBe(true);
    instance.noteRefusal("claude", NOW + 9 * HOUR);
    now += 60_000;
    instance.noteUsage(room());
    expect(instance.blockedUntil("claude"), "a later stretch with another reset is read from usage again").toBeNull();
    instance.stop();
  });
});
