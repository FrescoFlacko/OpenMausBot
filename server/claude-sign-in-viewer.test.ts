import type { IncomingMessage } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { claudeSignInFor, claudeSignInForRequest } from "./claude-sign-in-viewer.ts";
import { resolveRequestAuth, type RequestAuth, type ResolveOptions } from "./request-auth.ts";
import { SessionRegistry } from "./sessions.ts";

const desktop: RequestAuth = { kind: "loopback", scopes: ["admin", "client"], desktopViewer: true };
const local = (headers: Record<string, string> = {}, remoteAddress = "127.0.0.1") =>
  ({ method: "GET", headers: { host: "127.0.0.1:8799", ...headers }, socket: { remoteAddress, remoteFamily: "IPv4" } }) as unknown as IncomingMessage;

describe("how a viewer signs Claude in", () => {
  it("is the terminal only for the desktop app at a computer that is no Cloud", () => {
    expect(claudeSignInFor(desktop, {}, false)).toBe("terminal");
    expect(claudeSignInFor(desktop, { OMB_CLOUD_ROLE: "home" }, false)).toBe("in-app");
    expect(claudeSignInFor(desktop, { OMB_CLOUD_ROLE: "team" }, false)).toBe("in-app");
    expect(claudeSignInFor(desktop, { OMB_CLOUD_MACHINE_ID: "m-1" }, false), "any Cloud home setting").toBe("in-app");
    expect(claudeSignInFor(desktop, {}, true), "a Team Cloud").toBe("in-app");
    expect(claudeSignInFor(desktop, { OMB_CLAUDE_SIGN_IN: "in-app" }, false), "the two steps, tried at this computer").toBe("in-app");
    expect(claudeSignInFor(desktop, { OMB_CLAUDE_SIGN_IN: "terminal" }, false)).toBe("terminal");
    expect(claudeSignInFor({ kind: "loopback", scopes: ["admin", "client"] }, { OMB_CLAUDE_SIGN_IN: "terminal" }, false), "it never widens").toBe("in-app");
  });


  it("never offers the terminal to a proxied or remote request", () => {
    expect(claudeSignInForRequest(local(), desktop, {}, false)).toBe("terminal");
    expect(claudeSignInForRequest(local({ "x-forwarded-for": "203.0.113.9" }), desktop, {}, false)).toBe("in-app");
    expect(claudeSignInForRequest(local({}, "192.168.1.20"), desktop, {}, false)).toBe("in-app");
  });
});

describe("the request's mark of a person at this computer", () => {
  let dir: string;
  let sessions: SessionRegistry;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "omb-claude-viewer-"));
    sessions = new SessionRegistry({ file: join(dir, "sessions.json") });
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));
  const resolve = (headers: Record<string, string>, options: Partial<ResolveOptions> = {}) =>
    resolveRequestAuth(local(headers), { sessions, cookieName: "omb_session", streamPath: "/api/events", url: new URL("/api/instances", "http://x"), ...options }).auth;
  const page = { origin: "http://127.0.0.1:8799", "sec-fetch-site": "same-origin", "sec-fetch-dest": "empty" };

  it("is set for the desktop app's window and main process with the capability", () => {
    const withDesktop = { loopbackMutationToken: "owner-token" };
    expect(resolve({ ...page, "x-openmausbot-desktop-owner": "owner-token" }, withDesktop)).toMatchObject({ kind: "loopback", desktopViewer: true });
    expect(resolve({ "x-openmausbot-desktop-owner": "owner-token" }, withDesktop)).toMatchObject({ kind: "loopback", desktopViewer: true, desktopMain: true });
  });

  it("is set for a development server's own browser, never for its other callers", () => {
    expect(resolve(page, { trustLocalBrowser: true })).toMatchObject({ desktopViewer: true });
    expect(resolve({}, { trustLocalBrowser: true })).not.toHaveProperty("desktopViewer");
    expect(resolve({ ...page, "x-openmausbot-companion": "1" }, { trustLocalBrowser: true })).toBeNull();
  });

});
