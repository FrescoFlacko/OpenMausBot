import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { app, BrowserWindow, dialog, ipcMain, Menu, session, shell } from "electron";
import { devUrl, navigationTarget, serverCommand, serverEnv, serverPorts, waitForServer } from "./shell.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const DEV = process.argv.includes("--dev");
const PARTITION = "persist:openmausbot";
const ICON = join(ROOT, "public", "app-icon-512.png");
const LOADING_PAGE = `data:text/html;charset=utf-8,${encodeURIComponent(
  "<!doctype html><title>OpenMausBot</title><meta name=color-scheme content='light dark'>" +
  "<body style='margin:0;height:100vh;display:grid;place-items:center;font:14px system-ui;opacity:.6'>Starting OpenMausBot…</body>",
)}`;

// The legacy packaged app's userData folder is "OpenMausBot"; macOS and Windows would match "openmausbot" to it
// case-insensitively, sharing its single-instance lock and sessions.
app.setPath("userData", join(app.getPath("appData"), "OpenMausBot Shell"));

let appOrigin = null;
let mainWindow = null;
let server = null;
let serverTail = "";
let quitting = false;
let failed = false;

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });
  app.whenReady().then(start).catch(fail);
}

async function start() {
  if (process.platform === "darwin") app.dock?.setIcon(ICON);
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    ...(process.platform === "darwin" ? [{ role: "appMenu" }] : []),
    { role: "fileMenu" }, { role: "editMenu" }, { role: "viewMenu" }, { role: "windowMenu" },
  ]));
  guardSession(session.fromPartition(PARTITION));
  registerBridge();
  mainWindow = createWindow();
  const url = DEV ? devUrl(process.env) : await startServer();
  appOrigin = new URL(url).origin;
  await mainWindow?.loadURL(url);
}

function createWindow() {
  const window = new BrowserWindow({
    width: 1280, height: 860, minWidth: 900, minHeight: 600, title: "OpenMausBot", icon: ICON,
    webPreferences: {
      partition: PARTITION,
      preload: join(ROOT, "electron", "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
  });
  window.on("closed", () => { if (mainWindow === window) mainWindow = null; });
  void window.loadURL(LOADING_PAGE);
  return window;
}

const fromApp = (url) => navigationTarget(url ?? "", appOrigin) === "app";

function openOutside(url) {
  if (navigationTarget(url, appOrigin) !== "external") return Promise.resolve(false);
  return shell.openExternal(url).then(() => true, () => false);
}

app.on("web-contents-created", (_event, contents) => {
  contents.setWindowOpenHandler(({ url }) => {
    if (fromApp(url)) return { action: "allow" };
    void openOutside(url);
    return { action: "deny" };
  });
  for (const name of ["will-navigate", "will-redirect"]) {
    contents.on(name, (event) => {
      if (fromApp(event.url)) return;
      event.preventDefault();
      void openOutside(event.url);
    });
  }
  contents.on("will-attach-webview", (event) => event.preventDefault());
});

function guardSession(windowSession) {
  windowSession.setPermissionRequestHandler((_contents, _permission, decide, details) => decide(fromApp(details.requestingUrl)));
  windowSession.setPermissionCheckHandler((_contents, _permission, origin) => fromApp(origin));
}

/** The window.ogb bridge answers only the app's own page, never the loading page or anything it navigated to. */
function registerBridge() {
  ipcMain.handle("omb:pick-folder", async (event, current) => {
    if (!fromApp(event.senderFrame?.url)) return null;
    const options = { properties: ["openDirectory", "createDirectory"], ...(typeof current === "string" && current ? { defaultPath: current } : {}) };
    const owner = BrowserWindow.fromWebContents(event.sender);
    const { canceled, filePaths } = owner ? await dialog.showOpenDialog(owner, options) : await dialog.showOpenDialog(options);
    return canceled ? null : (filePaths[0] ?? null);
  });
  ipcMain.handle("omb:open-external", (event, url) => (fromApp(event.senderFrame?.url) && typeof url === "string" ? openOutside(url) : false));
}

async function startServer() {
  const staticDir = join(ROOT, "dist");
  if (!existsSync(join(staticDir, "index.html"))) throw new Error(`${staticDir} has no index.html. Run \`pnpm build\` first, or start with \`pnpm desktop\`.`);
  const { port, webhookPort } = await serverPorts(process.env);
  const probe = spawnSync("node", ["-p", "process.versions.node"], { encoding: "utf8", timeout: 10_000, windowsHide: true });
  const { command, electronNode } = serverCommand(probe.status === 0 ? probe.stdout.trim() : null, process.execPath);
  const child = spawn(command, ["--experimental-strip-types", join(ROOT, "server", "index.ts")], {
    cwd: ROOT,
    env: serverEnv(process.env, { port, webhookPort, staticDir, electronNode }),
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  server = child;
  for (const [from, to] of [[child.stdout, process.stdout], [child.stderr, process.stderr]]) {
    from.on("data", (chunk) => {
      to.write(chunk);
      serverTail = (serverTail + chunk).slice(-4_000);
    });
  }
  child.once("error", (error) => fail(error));
  child.once("exit", (code, signal) => {
    server = null;
    if (!quitting) fail(new Error(`The OpenMausBot server stopped (${signal ?? `exit code ${code}`}).`));
  });
  const url = `http://127.0.0.1:${port}/`;
  await waitForServer(url, { stopped: () => server !== child });
  return url;
}

function fail(error) {
  if (failed || quitting) return;
  failed = true;
  const hint = DEV ? "\n\nIs `pnpm dev` (Vite) running, with `pnpm dev:server` beside it?" : "";
  const message = `${error?.message ?? error}${hint}`;
  console.error(`OpenMausBot could not start: ${message}`);
  dialog.showErrorBox("OpenMausBot could not start", `${message}${serverTail ? `\n\n${serverTail.trim()}` : ""}`);
  app.quit();
}

function stopServer(child) {
  return new Promise((resolve) => {
    child.once("exit", () => resolve());
    if (process.platform === "win32") {
      spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true }).once("error", () => child.kill());
    } else {
      child.kill("SIGTERM");
    }
    setTimeout(() => {
      child.kill("SIGKILL");
      setTimeout(resolve, 1_000);
    }, 3_000);
  });
}

app.on("before-quit", (event) => {
  quitting = true;
  if (!server) return;
  event.preventDefault();
  const child = server;
  server = null;
  void stopServer(child).then(() => app.quit());
});

app.on("window-all-closed", () => app.quit());

for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => app.quit());
