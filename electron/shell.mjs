import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { dirname } from "node:path";

const LOCKED_SERVER_ENV = Object.freeze({
  OMB_OFF_THE_GRID: "1",
  OMB_TELEMETRY: "0",
  OMB_DAILY_CHECKIN: "0",
  OMB_DISABLE_ANNOUNCEMENTS: "1",
  OMB_COMPOSIO_BROKER: "off",
  OMB_DEV_TRUST_LOCAL_BROWSER: "1",
});

/** OMB_DESKTOP_PARENT makes the server ignore OMB_DEV_TRUST_LOCAL_BROWSER, which is how this window is trusted. */
const INHERITED_KEY_DROPPED = /^(ELECTRON_|OMB_DESKTOP_PARENT$)/;

/** `app`: stays in the window. `external`: http(s) elsewhere, for the default browser. `block`: anything else. */
export function navigationTarget(url, appOrigin) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return "block";
  }
  if (appOrigin && parsed.origin === appOrigin) return "app";
  return parsed.protocol === "http:" || parsed.protocol === "https:" ? "external" : "block";
}

export function devUrl(env) {
  return `http://127.0.0.1:${portFrom(env.OMB_UI_PORT, "OMB_UI_PORT") ?? 5199}/`;
}

function portFrom(value, name) {
  if (value === undefined || value === "") return undefined;
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`${name}="${value}" is not a port number.`);
  return port;
}

/** Holds every listener open until all are bound, so no two of the ports can be the same. */
export async function freeLoopbackPorts(count) {
  const servers = await Promise.all(Array.from({ length: count }, () => new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve(server));
  })));
  const ports = servers.map((server) => server.address().port);
  await Promise.all(servers.map((server) => new Promise((resolve) => server.close(resolve))));
  return ports;
}

/** An explicit OMB_PORT keeps the server's own webhook default, OMB_PORT + 1. */
export async function serverPorts(env) {
  const port = portFrom(env.OMB_PORT, "OMB_PORT");
  if (port !== undefined) return { port, webhookPort: portFrom(env.OMB_WEBHOOK_PORT, "OMB_WEBHOOK_PORT") ?? port + 1 };
  const [free, webhookPort] = await freeLoopbackPorts(2);
  return { port: free, webhookPort };
}

/** Electron's own Node runs the server when the PATH has no Node 24 or newer (a macOS Dock launch has a bare PATH). */
export function serverCommand(systemNodeVersion, electronPath) {
  const major = Number(/^v?(\d+)\./.exec(systemNodeVersion ?? "")?.[1]);
  return major >= 24 ? { command: "node", electronNode: false } : { command: electronPath, electronNode: true };
}

export function serverEnv(base, { port, webhookPort, staticDir, electronNode }) {
  const inherited = Object.fromEntries(Object.entries(base).filter(([key]) => !INHERITED_KEY_DROPPED.test(key)));
  return {
    ...inherited,
    ...LOCKED_SERVER_ENV,
    OMB_PORT: String(port),
    OMB_WEBHOOK_PORT: String(webhookPort),
    OMB_STATIC_DIR: staticDir,
    ...(electronNode ? { ELECTRON_RUN_AS_NODE: "1" } : {}),
  };
}

export async function waitForServer(url, { timeoutMs = 90_000, intervalMs = 250, stopped = () => false } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (stopped()) throw new Error("The server exited before it was ready.");
    const status = await fetch(url, { signal: AbortSignal.timeout(2_000) }).then(async (response) => {
      await response.body?.cancel();
      return response.status;
    }, () => 0);
    if (status === 200) return;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  throw new Error(`The server did not answer ${url} within ${Math.round(timeoutMs / 1000)} s.`);
}

export const WINDOW_SIZE = Object.freeze({ width: 1280, height: 860, minWidth: 900, minHeight: 600 });

/** How much of a saved window must still be on some display for it to come back there: enough to grab and drag. */
const MIN_VISIBLE_PX = 48;

export function readWindowState(file) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

export function writeWindowState(file, state) {
  const temp = `${file}.${process.pid}.tmp`;
  try {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(temp, `${JSON.stringify(state)}\n`);
    renameSync(temp, file);
    return true;
  } catch {
    return false;
  }
}

const visibleOn = (bounds, area) =>
  Math.min(bounds.x + bounds.width, area.x + area.width) - Math.max(bounds.x, area.x) >= MIN_VISIBLE_PX &&
  Math.min(bounds.y + bounds.height, area.y + area.height) - Math.max(bounds.y, area.y) >= MIN_VISIBLE_PX;

function centeredIn(area) {
  if (!area) return { width: WINDOW_SIZE.width, height: WINDOW_SIZE.height };
  const width = Math.max(WINDOW_SIZE.minWidth, Math.min(WINDOW_SIZE.width, area.width));
  const height = Math.max(WINDOW_SIZE.minHeight, Math.min(WINDOW_SIZE.height, area.height));
  return { x: area.x + Math.round((area.width - width) / 2), y: area.y + Math.round((area.height - height) / 2), width, height };
}

/** `saved` is whatever window-state.json held; `workAreas` the displays' work areas now. Saved bounds come back only
 * while they are still visibly on a display, otherwise the default size centred on `primary`. */
export function clampWindowState(saved, workAreas, primary = workAreas[0]) {
  const valid = typeof saved === "object" && saved !== null &&
    [saved.x, saved.y, saved.width, saved.height].every(Number.isFinite) && saved.width > 0 && saved.height > 0;
  if (!valid) return { ...centeredIn(primary), maximized: false };
  const maximized = saved.maximized === true;
  const bounds = {
    x: Math.round(saved.x),
    y: Math.round(saved.y),
    width: Math.max(WINDOW_SIZE.minWidth, Math.round(saved.width)),
    height: Math.max(WINDOW_SIZE.minHeight, Math.round(saved.height)),
  };
  return workAreas.some((area) => visibleOn(bounds, area)) ? { ...bounds, maximized } : { ...centeredIn(primary), maximized };
}

export const SPLASH_RETRY_URL = "openmausbot-shell:retry";
export const SPLASH_QUIT_URL = "openmausbot-shell:quit";
export const SPLASH_BACKGROUND = Object.freeze({ light: "#f7f7f5", dark: "#161616" });

const HTML_ESCAPES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const escapeHtml = (text) => String(text).replace(/[&<>"']/g, (char) => HTML_ESCAPES[char]);

const SPLASH_STYLE = `
:root{color-scheme:light dark;--bg:${SPLASH_BACKGROUND.light};--ink:#1d1d1b;--muted:#6b6b66;--line:#00000014;--well:#0000000a;--accent:#1d1d1b;--on-accent:#fff}
@media (prefers-color-scheme:dark){:root{--bg:${SPLASH_BACKGROUND.dark};--ink:#ececea;--muted:#9a9a95;--line:#ffffff1a;--well:#ffffff0d;--accent:#ececea;--on-accent:#161616}}
*{box-sizing:border-box}
html,body{margin:0;height:100%;background:var(--bg);color:var(--ink);font:14px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif;-webkit-user-select:none;user-select:none;cursor:default}
body{display:grid;place-items:center;padding:32px}
main{display:flex;flex-direction:column;align-items:center;gap:14px;max-width:640px;width:100%;text-align:center}
.spinner{width:22px;height:22px;border-radius:50%;border:2px solid var(--line);border-top-color:var(--muted);animation:spin .8s linear infinite}
@keyframes spin{to{transform:rotate(1turn)}}
@media (prefers-reduced-motion:reduce){.spinner{animation-duration:2.4s}}
p{margin:0;color:var(--muted)}
h1{margin:0;font-size:16px;font-weight:600}
.log{display:flex;flex-direction:column-reverse;width:100%;max-height:40vh;overflow:auto;border:1px solid var(--line);border-radius:8px;background:var(--well);text-align:left}
pre{margin:0;padding:10px 12px;font:12px/1.45 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;white-space:pre-wrap;overflow-wrap:anywhere;-webkit-user-select:text;user-select:text;cursor:text}
nav{display:flex;gap:8px;margin-top:4px}
a{padding:6px 14px;border-radius:7px;border:1px solid var(--line);color:var(--ink);text-decoration:none;font-weight:500}
a.primary{background:var(--accent);border-color:var(--accent);color:var(--on-accent)}
a:focus-visible{outline:2px solid var(--muted);outline-offset:2px}`;

/** The window's own page while the server starts, or, given `error`, why it could not with the log's tail and Retry. */
export function splashHtml({ error = null, detail = "" } = {}) {
  const body = error === null
    ? `<main aria-busy="true"><div class="spinner" role="progressbar" aria-label="Starting"></div><p>Starting OpenMausBot…</p></main>`
    : `<main role="alert"><h1>OpenMausBot couldn’t start</h1><p>${escapeHtml(error)}</p>` +
      (detail ? `<div class="log"><pre>${escapeHtml(detail)}</pre></div>` : "") +
      `<nav><a class="primary" href="${SPLASH_RETRY_URL}" autofocus>Retry</a><a href="${SPLASH_QUIT_URL}">Quit</a></nav></main>`;
  return "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\">" +
    "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; style-src 'unsafe-inline'\">" +
    `<title>OpenMausBot</title><style>${SPLASH_STYLE}</style></head><body>${body}</body></html>`;
}

export const splashUrl = (state) => `data:text/html;charset=utf-8,${encodeURIComponent(splashHtml(state))}`;

/** Permissions the app's own page needs; every other origin and every other permission is refused. */
const APP_PERMISSIONS = new Set(["notifications", "clipboard-sanitized-write", "clipboard-read", "fullscreen"]);

export function permissionAllowed(permission, requestingUrl, appOrigin) {
  return APP_PERMISSIONS.has(permission) && navigationTarget(requestingUrl ?? "", appOrigin) === "app";
}

const boundedText = (value, max) => (typeof value === "string" ? value.trim().slice(0, max) : "");

/** A notification the page asked for, cut to sane lengths; null when it has no title. `target` is the thread a click
 * opens, when the page named one. */
export function notificationNote(input) {
  if (typeof input !== "object" || input === null) return null;
  const title = boundedText(input.title, 256);
  if (!title) return null;
  const botId = boundedText(input.botId, 256);
  const threadId = boundedText(input.threadId, 256);
  return {
    title,
    body: boundedText(input.body, 2_000),
    silent: input.silent === true,
    tag: boundedText(input.tag, 256) || null,
    target: botId && threadId ? { botId, threadId } : null,
  };
}

export function menuTemplate(platform) {
  const mac = platform === "darwin";
  return [
    ...(mac ? [{ role: "appMenu" }] : []),
    { label: "File", submenu: [mac ? { role: "close" } : { role: "quit" }] },
    {
      label: "Edit",
      submenu: [
        { role: "undo" }, { role: "redo" }, { type: "separator" },
        { role: "cut" }, { role: "copy" }, { role: "paste" },
        ...(mac ? [{ role: "pasteAndMatchStyle" }] : []),
        { role: "delete" }, { role: "selectAll" },
      ],
    },
    {
      label: "View",
      submenu: [
        { role: "reload" }, { role: "forceReload" }, { role: "toggleDevTools" }, { type: "separator" },
        { role: "resetZoom" },
        // Electron 45's default zoomIn accelerator is Ctrl/Cmd+Plus, which needs Shift on most layouts.
        { role: "zoomIn", accelerator: "CommandOrControl+=" },
        { role: "zoomIn", accelerator: "CommandOrControl+Plus", visible: false },
        { role: "zoomOut" }, { type: "separator" },
        { role: "togglefullscreen" },
      ],
    },
    {
      label: "Window",
      submenu: mac
        ? [{ role: "minimize" }, { role: "zoom" }, { type: "separator" }, { role: "front" }]
        : [{ role: "minimize" }, { role: "close" }],
    },
  ];
}
