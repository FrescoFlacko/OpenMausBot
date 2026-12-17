import { createServer } from "node:net";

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
