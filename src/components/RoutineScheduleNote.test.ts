import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

const page = vi.hoisted(() => ({ local: true }));
vi.mock("./onboarding/WelcomeGate", () => ({ localDesktopPage: () => page.local }));
vi.mock("@/lib/brand", () => ({ productName: () => "MausBot" }));

const { RoutineScheduleNote } = await import("./RoutineScheduleNote");
const note = () => renderToStaticMarkup(createElement(RoutineScheduleNote));

afterEach(() => { page.local = true; vi.unstubAllGlobals(); });

describe("where a routine runs, said where it is scheduled", () => {
  it("on this computer: while the app is open, and nothing about a Cloud", () => {
    vi.stubGlobal("window", { ogb: { remoteClient: { active: false } } });
    const html = note();
    expect(html).toContain('data-routine-schedule-note="local"');
    expect(html).toContain("Runs while MausBot is open on this computer.");
    expect(html).not.toContain("<button");
  });

  it("on another server, or with this window showing another computer: while the app runs there", () => {
    vi.stubGlobal("window", { ogb: { remoteClient: { active: true } } });
    expect(note()).toContain('data-routine-schedule-note="server"');
    page.local = false;
    vi.stubGlobal("window", {});
    expect(note()).toContain("Runs while the app is running here.");
  });
});
