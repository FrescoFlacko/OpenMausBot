import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeTheme, Notification, screen, session, shell } from "electron";
import {
  clampWindowState, devUrl, menuTemplate, navigationTarget, notificationNote, permissionAllowed, readWindowState,
  serverCommand, serverEnv, serverPorts, SPLASH_BACKGROUND, SPLASH_QUIT_URL, SPLASH_RETRY_URL, splashUrl,
  waitForServer, WINDOW_SIZE, writeWindowState,
} from "./shell.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const DEV = process.argv.includes("--dev");
const PARTITION = "persist:openmausbot";
const ICON = join(ROOT, "public", "app-icon-512.png");

// The legacy packaged app's userData folder is "OpenMausBot"; macOS and Windows would match "openmausbot" to it
// case-insensitively, sharing its single-instance lock and sessions.
app.setPath("userData", join(app.getPath("appData"), "OpenMausBot Shell"));
const WINDOW_STATE_FILE = join(app.getPath("userData"), "window-state.json");

let appOrigin = null;
let mainWindow = null;
let server = null;
let stopping = Promise.resolve();
let serverTail = "";
let quitting = false;
let failed = false;
let attempt = 0;

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", bringToFront);
  app.whenReady().then(start).catch(fail);
}

function start() {
  if (process.platform === "darwin") app.dock?.setIcon(ICON);
  Menu.setApplicationMenu(Menu.buildFromTemplate(menuTemplate(process.platform)));
  guardSession(session.fromPartition(PARTITION));
  registerBridge();
  mainWindow = createWindow();
  void launch();
}

async function launch() {
  const current = ++attempt;
  failed = false;
  serverTail = "";
  void mainWindow?.loadURL(splashUrl()).catch(() => undefined);
  try {
    await stopping;
    const url = DEV ? devUrl(process.env) : await startServer();
    if (current !== attempt) return;
    appOrigin = new URL(url).origin;
    await mainWindow?.loadURL(url);
  } catch (error) {
    if (current === attempt) fail(error);
  }
}

function createWindow() {
  const { maximized, ...bounds } = clampWindowState(
    readWindowState(WINDOW_STATE_FILE),
    screen.getAllDisplays().map((display) => display.workArea),
    screen.getPrimaryDisplay().workArea,
  );
  const window = new BrowserWindow({
    ...bounds,
    minWidth: WINDOW_SIZE.minWidth,
    minHeight: WINDOW_SIZE.minHeight,
    title: "OpenMausBot",
    icon: ICON,
    backgroundColor: nativeTheme.shouldUseDarkColors ? SPLASH_BACKGROUND.dark : SPLASH_BACKGROUND.light,
    webPreferences: {
      partition: PARTITION,
      preload: join(ROOT, "electron", "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
  });
  if (maximized) window.maximize();
  rememberBounds(window);
  window.on("closed", () => { if (mainWindow === window) mainWindow = null; });
  return window;
}

function rememberBounds(window) {
  let timer = null;
  const save = () => {
    clearTimeout(timer);
    timer = null;
    if (!window.isDestroyed()) writeWindowState(WINDOW_STATE_FILE, { ...window.getNormalBounds(), maximized: window.isMaximized() });
  };
  const saveSoon = () => {
    clearTimeout(timer);
    timer = setTimeout(save, 400);
  };
  for (const name of ["resize", "move", "maximize", "unmaximize"]) window.on(name, saveSoon);
  window.on("close", save);
}

function bringToFront() {
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
  if (process.platform === "darwin") app.focus({ steal: true });
}

const fromApp = (url) => navigationTarget(url ?? "", appOrigin) === "app";

function openOutside(url) {
  if (navigationTarget(url, appOrigin) !== "external") return Promise.resolve(false);
  return shell.openExternal(url).then(() => true, () => false);
}

/** The error page's Retry and Quit links act only while it is showing. */
function splashAction(url) {
  if (!failed || (url !== SPLASH_RETRY_URL && url !== SPLASH_QUIT_URL)) return false;
  if (url === SPLASH_RETRY_URL) void launch();
  else app.quit();
  return true;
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
      if (!splashAction(event.url)) void openOutside(event.url);
    });
  }
  contents.on("will-attach-webview", (event) => event.preventDefault());
});

function guardSession(windowSession) {
  windowSession.setPermissionRequestHandler((_contents, permission, decide, details) =>
    decide(permissionAllowed(permission, details.requestingUrl, appOrigin)));
  windowSession.setPermissionCheckHandler((_contents, permission, origin) => permissionAllowed(permission, origin, appOrigin));
}

/** Notifications main shows, held until they close: Electron drops a collected one's click. */
const shownNotifications = new Map();

function showNotification(sender, input) {
  const note = notificationNote(input);
  if (!note || !Notification.isSupported()) return false;
  if (note.tag) for (const [other, tag] of shownNotifications) if (tag === note.tag) other.close();
  const notification = new Notification({ title: note.title, body: note.body, silent: note.silent, icon: ICON });
  shownNotifications.set(notification, note.tag);
  const forget = () => shownNotifications.delete(notification);
  notification.once("close", forget);
  notification.once("click", () => {
    forget();
    bringToFront();
    if (note.target && !sender.isDestroyed() && fromApp(sender.getURL())) sender.send("omb:notification-open", note.target);
  });
  notification.show();
  return true;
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
  ipcMain.handle("omb:notify", (event, note) => fromApp(event.senderFrame?.url) && showNotification(event.sender, note));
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
  child.once("error", (error) => { if (server === child) fail(error); });
  child.once("exit", (code, signal) => {
    if (server !== child) return;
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
  const hint = DEV ? " Is `pnpm dev` (Vite) running, with `pnpm dev:server` beside it?" : "";
  const message = `${error?.message ?? error}${hint}`;
  console.error(`OpenMausBot could not start: ${message}`);
  if (server) {
    const child = server;
    server = null;
    stopping = stopServer(child);
  }
  if (mainWindow) {
    void mainWindow.loadURL(splashUrl({ error: message, detail: serverTail.trim() })).catch(() => undefined);
    bringToFront();
    return;
  }
  dialog.showErrorBox("OpenMausBot could not start", `${message}${serverTail ? `\n\n${serverTail.trim()}` : ""}`);
  app.quit();
}

function stopServer(child) {
  return new Promise((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) return resolve();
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
