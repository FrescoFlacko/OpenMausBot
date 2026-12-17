import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  clampWindowState, devUrl, freeLoopbackPorts, menuTemplate, navigationTarget, notificationNote, permissionAllowed,
  readWindowState, serverCommand, serverEnv, serverPorts, SPLASH_QUIT_URL, SPLASH_RETRY_URL, splashHtml, splashUrl,
  waitForServer, writeWindowState,
} from "./shell.mjs";

const APP = "http://127.0.0.1:4321";

describe("navigationTarget", () => {
  it("keeps the app's own origin in the window", () => {
    expect(navigationTarget(`${APP}/settings?x=1`, APP)).toBe("app");
  });

  it("sends other http(s) pages to the default browser", () => {
    expect(navigationTarget("https://github.com/x", APP)).toBe("external");
    expect(navigationTarget("http://127.0.0.1:4322/", APP)).toBe("external");
    expect(navigationTarget("http://localhost:4321/", APP)).toBe("external");
  });

  it("blocks other schemes and garbage", () => {
    for (const url of ["file:///etc/passwd", "javascript:alert(1)", "data:text/html,hi", "mailto:a@b.c", "not a url", ""]) {
      expect(navigationTarget(url, APP)).toBe("block");
    }
  });

  it("trusts nothing before the app has an origin", () => {
    expect(navigationTarget(`${APP}/`, null)).toBe("external");
    expect(navigationTarget("data:text/html,x", null)).toBe("block");
  });
});

describe("ports", () => {
  it("allocates distinct loopback ports", async () => {
    const ports = await freeLoopbackPorts(3);
    expect(new Set(ports).size).toBe(3);
    for (const port of ports) expect(port).toBeGreaterThan(0);
  });

  it("honours an explicit OMB_PORT with the server's webhook default", async () => {
    expect(await serverPorts({ OMB_PORT: "9100" })).toEqual({ port: 9100, webhookPort: 9101 });
    expect(await serverPorts({ OMB_PORT: "9100", OMB_WEBHOOK_PORT: "9200" })).toEqual({ port: 9100, webhookPort: 9200 });
  });

  it("picks two free ports when OMB_PORT is unset", async () => {
    const { port, webhookPort } = await serverPorts({});
    expect(port).not.toBe(webhookPort);
  });

  it("refuses a malformed port", async () => {
    await expect(serverPorts({ OMB_PORT: "80abc" })).rejects.toThrow(/OMB_PORT/);
    expect(() => devUrl({ OMB_UI_PORT: "70000" })).toThrow(/OMB_UI_PORT/);
  });

  it("points dev mode at Vite", () => {
    expect(devUrl({})).toBe("http://127.0.0.1:5199/");
    expect(devUrl({ OMB_UI_PORT: "6000" })).toBe("http://127.0.0.1:6000/");
  });
});

describe("server launch", () => {
  it("uses the PATH's Node 24+ and otherwise Electron as Node", () => {
    expect(serverCommand("24.1.0", "/e")).toEqual({ command: "node", electronNode: false });
    expect(serverCommand("v26.12.1", "/e")).toEqual({ command: "node", electronNode: false });
    expect(serverCommand("22.18.0", "/e")).toEqual({ command: "/e", electronNode: true });
    expect(serverCommand(null, "/e")).toEqual({ command: "/e", electronNode: true });
  });

  it("locks the server down and keeps the person's environment", () => {
    const env = serverEnv(
      { PATH: "/bin", HOME: "/h", COPILOT_HOME: "/c", GH_TOKEN: "t", OMB_TELEMETRY: "1", OMB_DESKTOP_PARENT: "1", ELECTRON_ENABLE_LOGGING: "1" },
      { port: 1, webhookPort: 2, staticDir: "/repo/dist", electronNode: false },
    );
    expect(env).toEqual({
      PATH: "/bin", HOME: "/h", COPILOT_HOME: "/c", GH_TOKEN: "t",
      OMB_OFF_THE_GRID: "1", OMB_TELEMETRY: "0", OMB_DAILY_CHECKIN: "0", OMB_DISABLE_ANNOUNCEMENTS: "1",
      OMB_COMPOSIO_BROKER: "off", OMB_DEV_TRUST_LOCAL_BROWSER: "1",
      OMB_PORT: "1", OMB_WEBHOOK_PORT: "2", OMB_STATIC_DIR: "/repo/dist",
    });
    expect(serverEnv({}, { port: 1, webhookPort: 2, staticDir: "/d", electronNode: true }).ELECTRON_RUN_AS_NODE).toBe("1");
  });

  it("waits for a 200 and gives up when the server stops", async () => {
    let calls = 0;
    const http = createServer((_req, res) => { res.statusCode = ++calls < 3 ? 503 : 200; res.end(); });
    await new Promise((resolve) => http.listen(0, "127.0.0.1", resolve));
    try {
      await waitForServer(`http://127.0.0.1:${http.address().port}/`, { intervalMs: 10, timeoutMs: 5_000 });
      expect(calls).toBe(3);
    } finally {
      http.close();
    }
    await expect(waitForServer("http://127.0.0.1:1/", { intervalMs: 10, stopped: () => true })).rejects.toThrow(/exited/);
    await expect(waitForServer("http://127.0.0.1:1/", { intervalMs: 10, timeoutMs: 50 })).rejects.toThrow(/did not answer/);
  });
});

describe("window state", () => {
  const PRIMARY = { x: 0, y: 25, width: 1920, height: 1055 };
  const RIGHT = { x: 1920, y: 0, width: 2560, height: 1440 };
  const dirs = [];
  const tempFile = () => {
    const dir = mkdtempSync(join(tmpdir(), "omb-window-state-"));
    dirs.push(dir);
    return join(dir, "nested", "window-state.json");
  };
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  it("keeps bounds that are on a display, including a second one", () => {
    expect(clampWindowState({ x: 100, y: 120, width: 1400, height: 900, maximized: false }, [PRIMARY, RIGHT], PRIMARY))
      .toEqual({ x: 100, y: 120, width: 1400, height: 900, maximized: false });
    expect(clampWindowState({ x: 2200, y: 200, width: 1600, height: 1000, maximized: true }, [PRIMARY, RIGHT], PRIMARY))
      .toEqual({ x: 2200, y: 200, width: 1600, height: 1000, maximized: true });
  });

  it("keeps a window hanging partly off a display while enough of it shows", () => {
    expect(clampWindowState({ x: -1200, y: 100, width: 1280, height: 860 }, [PRIMARY], PRIMARY))
      .toEqual({ x: -1200, y: 100, width: 1280, height: 860, maximized: false });
  });

  it("centres the default size on the primary display when the saved one's display is gone", () => {
    expect(clampWindowState({ x: 2200, y: 200, width: 1600, height: 1000, maximized: true }, [PRIMARY], PRIMARY))
      .toEqual({ x: 320, y: 123, width: 1280, height: 860, maximized: true });
  });

  it("treats a sliver at a display's edge as off screen", () => {
    expect(clampWindowState({ x: 1900, y: 100, width: 1280, height: 860 }, [PRIMARY], PRIMARY)).toMatchObject({ x: 320, y: 123 });
    expect(clampWindowState({ x: 100, y: -850, width: 1280, height: 860 }, [PRIMARY], PRIMARY)).toMatchObject({ x: 320, y: 123 });
  });

  it("rounds and enforces the minimum size", () => {
    expect(clampWindowState({ x: 10.4, y: 30.6, width: 300, height: 200 }, [PRIMARY], PRIMARY))
      .toEqual({ x: 10, y: 31, width: 900, height: 600, maximized: false });
  });

  it("fits the default size to a small primary display", () => {
    expect(clampWindowState(null, [{ x: 0, y: 0, width: 1024, height: 700 }])).toEqual({ x: 0, y: 0, width: 1024, height: 700, maximized: false });
  });

  it("falls back cleanly on anything malformed", () => {
    for (const saved of [null, undefined, "x", 42, [], {}, { x: "1", y: 2, width: 3, height: 4 }, { x: 0, y: 0, width: 0, height: 900 },
      { x: Number.NaN, y: 0, width: 1000, height: 900 }, { x: 0, y: 0, width: Infinity, height: 900, maximized: true }]) {
      expect(clampWindowState(saved, [PRIMARY], PRIMARY)).toEqual({ x: 320, y: 123, width: 1280, height: 860, maximized: false });
    }
  });

  it("lets Electron centre the window when no display is known", () => {
    expect(clampWindowState({ x: 0, y: 0, width: 1000, height: 800 }, [])).toEqual({ width: 1280, height: 860, maximized: false });
  });

  it("round-trips through the file, and reads a corrupt or missing one as nothing", () => {
    const file = tempFile();
    expect(readWindowState(file)).toBeNull();
    const state = { x: 5, y: 6, width: 1000, height: 700, maximized: true };
    expect(writeWindowState(file, state)).toBe(true);
    expect(readWindowState(file)).toEqual(state);
    expect(readdirSync(join(file, ".."))).toEqual(["window-state.json"]);
    writeFileSync(file, "{\"x\": 5, \"y\":");
    expect(readWindowState(file)).toBeNull();
    expect(clampWindowState(readWindowState(file), [PRIMARY], PRIMARY)).toEqual({ x: 320, y: 123, width: 1280, height: 860, maximized: false });
  });

  it("reports a write it could not make instead of throwing", () => {
    const file = tempFile();
    writeFileSync(join(file, "..", "..", "blocker"), "");
    expect(writeWindowState(join(file, "..", "..", "blocker", "window-state.json"), { x: 1 })).toBe(false);
  });
});

describe("splash page", () => {
  it("shows a spinner and the starting line, with no script allowed", () => {
    const html = splashHtml();
    expect(html).toContain("Starting OpenMausBot…");
    expect(html).toContain("class=\"spinner\"");
    expect(html).toContain("prefers-color-scheme:dark");
    expect(html).toContain("prefers-reduced-motion");
    expect(html).toContain("content=\"default-src 'none'; style-src 'unsafe-inline'\"");
    expect(html).not.toContain("<script");
    expect(html).not.toContain(SPLASH_RETRY_URL);
  });

  it("shows the error and the log's tail escaped, with Retry and Quit", () => {
    const html = splashHtml({
      error: "Port <b>9100</b> & \"friends\" aren't free",
      detail: "Error: <script>alert('x')</script>\n    at server/index.ts:1",
    });
    expect(html).toContain("OpenMausBot couldn’t start");
    expect(html).toContain("Port &lt;b&gt;9100&lt;/b&gt; &amp; &quot;friends&quot; aren&#39;t free");
    expect(html).toContain("Error: &lt;script&gt;alert(&#39;x&#39;)&lt;/script&gt;\n    at server/index.ts:1");
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("<b>");
    expect(html).toContain(`href="${SPLASH_RETRY_URL}"`);
    expect(html).toContain(`href="${SPLASH_QUIT_URL}"`);
    expect(html).not.toContain("Starting OpenMausBot…");
  });

  it("leaves the log box out when there is no log", () => {
    expect(splashHtml({ error: "boom" })).not.toContain("<pre>");
  });

  it("encodes the page as a data URL", () => {
    const url = splashUrl({ error: "a#b%c" });
    expect(url.startsWith("data:text/html;charset=utf-8,")).toBe(true);
    expect(url).not.toContain("#");
    expect(decodeURIComponent(url.slice(url.indexOf(",") + 1))).toBe(splashHtml({ error: "a#b%c" }));
    expect(navigationTarget(url, APP)).toBe("block");
  });

  it("keeps Retry and Quit off every other path", () => {
    for (const url of [SPLASH_RETRY_URL, SPLASH_QUIT_URL]) expect(navigationTarget(url, APP)).toBe("block");
  });
});

describe("permissions", () => {
  it("grants notifications to the app's own page only", () => {
    expect(permissionAllowed("notifications", `${APP}/chat/1`, APP)).toBe(true);
    expect(permissionAllowed("notifications", APP, APP)).toBe(true);
    for (const url of ["http://127.0.0.1:4322/", "http://localhost:4321/", "https://evil.example/", "data:text/html,x", "file:///x", "", undefined]) {
      expect(permissionAllowed("notifications", url, APP)).toBe(false);
    }
  });

  it("refuses everything before the app has an origin", () => {
    expect(permissionAllowed("notifications", `${APP}/`, null)).toBe(false);
  });

  it("refuses the app's page any permission it does not need", () => {
    for (const permission of ["media", "geolocation", "midi", "midiSysex", "pointerLock", "openExternal", "display-capture", "hid", "serial", "usb", "unknown"]) {
      expect(permissionAllowed(permission, `${APP}/`, APP)).toBe(false);
    }
  });

  it("keeps copy, paste and full screen working on the app's page only", () => {
    for (const permission of ["clipboard-sanitized-write", "clipboard-read", "fullscreen"]) {
      expect(permissionAllowed(permission, `${APP}/`, APP)).toBe(true);
      expect(permissionAllowed(permission, "https://evil.example/", APP)).toBe(false);
    }
  });
});

describe("notifications", () => {
  it("keeps a title, body and the thread a click opens", () => {
    expect(notificationNote({ title: " Scout ", body: "Done.", botId: "b1", threadId: "t1", tag: "openmausbot:b1", silent: true, picture: "/x.png" }))
      .toEqual({ title: "Scout", body: "Done.", silent: true, tag: "openmausbot:b1", target: { botId: "b1", threadId: "t1" } });
    expect(notificationNote({ title: "Cron finished", body: "Daily digest" }))
      .toEqual({ title: "Cron finished", body: "Daily digest", silent: false, tag: null, target: null });
  });

  it("refuses a note without a title and cuts long text", () => {
    for (const input of [null, undefined, "hi", {}, { title: "   " }, { title: 5, body: "x" }]) expect(notificationNote(input)).toBeNull();
    const note = notificationNote({ title: "t".repeat(1_000), body: "b".repeat(10_000), body2: 1, botId: "b1" });
    expect(note.title).toHaveLength(256);
    expect(note.body).toHaveLength(2_000);
    expect(note.target).toBeNull();
  });
});

describe("application menu", () => {
  const roles = (template, label) => template.find((menu) => menu.label === label).submenu.map((item) => item.role).filter(Boolean);

  it.each(["darwin", "win32", "linux"])("gives %s the edit shortcuts, view controls and Quit", (platform) => {
    const template = menuTemplate(platform);
    expect(template.map((menu) => menu.label ?? menu.role)).toEqual([...(platform === "darwin" ? ["appMenu"] : []), "File", "Edit", "View", "Window"]);
    expect(roles(template, "Edit")).toEqual(expect.arrayContaining(["undo", "redo", "cut", "copy", "paste", "selectAll"]));
    expect(roles(template, "View")).toEqual(expect.arrayContaining(["reload", "forceReload", "toggleDevTools", "resetZoom", "zoomIn", "zoomOut"]));
    const quitInFile = roles(template, "File").includes("quit");
    expect(quitInFile).toBe(platform !== "darwin");
  });

  it("zooms in on Ctrl/Cmd+= as well as Ctrl/Cmd+Plus", () => {
    const zoomIn = menuTemplate("linux").find((menu) => menu.label === "View").submenu.filter((item) => item.role === "zoomIn");
    expect(zoomIn.map((item) => item.accelerator)).toEqual(["CommandOrControl+=", "CommandOrControl+Plus"]);
  });
});
