import { createServer } from "node:http";
import { describe, expect, it } from "vitest";
import { devUrl, freeLoopbackPorts, navigationTarget, serverCommand, serverEnv, serverPorts, waitForServer } from "./shell.mjs";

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
