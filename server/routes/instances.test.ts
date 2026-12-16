// A finished sign-in step changes what an engine reports: the next engine list probes its CLI again.
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { DATA_DIR, type AppConfig } from "../config.ts";
import type { ProviderAuthenticationStart, ProviderAuthenticationStatus } from "../contracts.ts";
import { ENGINE_LIST_REUSE_MS, ProviderRegistry } from "../harness/registry.ts";
import { json, readBody } from "../harness/http.ts";
import { ProviderAuthSessions } from "../provider-auth-sessions.ts";
import type { RequestAuth } from "../request-auth.ts";
import { makeFakeDriver } from "../testing/fake-driver.ts";
import { createInstanceRoutes, type InstanceRouteDeps } from "./instances.ts";
import { dispatchRoutes } from "./table.ts";

const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise((done) => server.close(done))));
});

async function serve(extra: Partial<InstanceRouteDeps> = {}, authFor: RequestAuth | ((req: IncomingMessage, url: URL) => RequestAuth | null) = { kind: "loopback", scopes: ["admin"] }) {
  const fake = makeFakeDriver();
  const registry = new ProviderRegistry([fake.driver]);
  await registry.load({ a: { driver: "fake" } });
  const sign = {
    start: { phase: "waiting", flowId: "flow-1", authorizationUrl: "https://example.test/sign-in", expiresAt: null } as ProviderAuthenticationStart,
    status: { phase: "waiting", flowId: "flow-1", authorizationUrl: null, expiresAt: null } as ProviderAuthenticationStatus,
  };
  Object.assign(registry.get("a")!, {
    startAuthentication: async () => ({ ...sign.start }),
    getAuthentication: async () => ({ ...sign.status }),
    completeAuthentication: async () => {},
    cancelAuthentication: async () => {},
    signOut: async () => {},
  });
  const deps = {
    store: { bots: [], tasks: () => [] },
    cfg: { instances: { a: { driver: "fake" } } } as unknown as AppConfig,
    registry,
    sessions: { isLive: () => true },
    providerAuthSessions: new ProviderAuthSessions(),
    hostedModels: false,
    providerConfigBusy: { get: () => false, set: () => {} },
    providerInstancesChanging: new Set<string>(),
    describeInstances: () => registry.describe({ reuse: { ms: ENGINE_LIST_REUSE_MS, changed: () => {} } }),
    threadBusy: () => false,
    botForThread: () => null,
    activeGroupTurnForBot: () => null,
    ...extra,
  } as unknown as InstanceRouteDeps;
  const routes = [createInstanceRoutes(deps)];
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const auth = typeof authFor === "function" ? authFor(req, url) : authFor;
    if (!auth) return json(res, 401, { error: "not signed in" });
    try {
      const handled = await dispatchRoutes(routes, {
        req, res, url, path: url.pathname, method: req.method ?? "GET",
        auth, json, readBody,
      });
      if (!handled) json(res, 404, { from: "inline routes" });
    } catch (error) {
      const status = (error as { status?: unknown })?.status;
      json(res, typeof status === "number" ? status : 500, { error: error instanceof Error ? error.message : String(error) });
    }
  });
  servers.push(server);
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = async (method: string, path: string, body?: unknown) => {
    const response = await fetch(`${base}${path}`, {
      method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body),
    });
    expect(response.status, `${method} ${path}`).toBe(200);
    return response.json() as Promise<any>;
  };
  const probesAfterList = async () => {
    await call("GET", "/api/instances");
    return fake.probes.length;
  };
  return { sign, call, probesAfterList, base, fake, registry };
}

describe("engine sign-in routes", () => {
  it("probe the engine again after a sign-in that finished at once, a device sign-in, a pasted code or a sign-out", async () => {
    const { sign, call, probesAfterList } = await serve();
    expect(await probesAfterList()).toBe(1);
    expect(await probesAfterList()).toBe(1);

    // Still waiting: nothing changed yet.
    expect((await call("POST", "/api/instances/a/auth/start", {})).auth).toMatchObject({ phase: "waiting" });
    expect((await call("GET", "/api/instances/a/auth/status?flowId=flow-1")).auth).toMatchObject({ phase: "waiting" });
    expect(await probesAfterList()).toBe(1);

    sign.status.phase = "succeeded";
    expect((await call("GET", "/api/instances/a/auth/status?flowId=flow-1")).auth).toMatchObject({ phase: "succeeded" });
    expect(await probesAfterList()).toBe(2);

    sign.start.flowId = "flow-2";
    await call("POST", "/api/instances/a/auth/start", {});
    expect(await probesAfterList()).toBe(2);
    await call("POST", "/api/instances/a/auth/complete", { flowId: "flow-2", code: "pasted-code" });
    expect(await probesAfterList()).toBe(3);

    sign.start.phase = "succeeded";
    expect((await call("POST", "/api/instances/a/auth/start", {})).auth).toMatchObject({ phase: "succeeded" });
    expect(await probesAfterList()).toBe(4);

    await call("POST", "/api/instances/a/auth/sign-out", {});
    expect(await probesAfterList()).toBe(5);
  });
});

const phoneHeaders = { "x-openmausbot-companion": "1", "x-openmausbot-companion-device": "phone-1" };

describe("browser sign-in from a paired phone", () => {
  const start = (base: string, headers: Record<string, string> = {}) =>
    fetch(`${base}/api/instances/a/auth/start`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: "{}" });

  it("is refused with the instruction to use the computer, while a code sign-in and the desktop itself are not", async () => {
    const phone: RequestAuth = { kind: "loopback", scopes: ["admin", "client"], companionDevice: "phone-1" };
    const onPhone = await serve({}, phone);
    const desktop = await serve();
    const instance = (served: typeof onPhone) => served.registry.get("a") as { authenticationMethod?: string };

    instance(onPhone).authenticationMethod = "browser";
    const refused = await start(onPhone.base);
    expect(refused.status).toBe(403);
    expect(((await refused.json()) as { error: string }).error).toMatch(/happens in a browser on the computer/);

    instance(onPhone).authenticationMethod = "browser-pkce";
    const pkce = await start(onPhone.base);
    expect(pkce.status).toBe(403);
    expect(((await pkce.json()) as { error: string }).error).toMatch(/finishes in a browser on the computer/);

    instance(onPhone).authenticationMethod = undefined;
    expect((await start(onPhone.base)).status).toBe(200);

    instance(onPhone).authenticationMethod = "code";
    expect((await start(onPhone.base)).status).toBe(200);

    instance(desktop).authenticationMethod = "browser";
    // The standalone companion has no desktop token: its phone is plain loopback carrying only the companion's mark.
    expect((await start(desktop.base, phoneHeaders)).status).toBe(403);
    expect((await start(desktop.base)).status).toBe(200);
  });
});

describe("whose sign-in it is", () => {
  it("gives a phone its own, so it never resumes or cancels the computer's", async () => {
    const { base } = await serve();
    const start = (headers: Record<string, string> = {}) =>
      fetch(`${base}/api/instances/a/auth/start`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: "{}" });
    const cancel = (headers: Record<string, string> = {}) =>
      fetch(`${base}/api/instances/a/auth/cancel`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify({ flowId: "flow-1" }) });

    expect((await start()).status).toBe(200);
    expect((await start(phoneHeaders)).status).toBe(409);
    expect((await cancel(phoneHeaders)).status).toBe(404);
    expect((await start()).status).toBe(200);
    expect((await cancel()).status).toBe(200);
  });
});

describe("the engine list", () => {
  it("answers again from the last status read, and reads every engine again when asked for fresh", async () => {
    const { call, probesAfterList, fake } = await serve();
    expect(await probesAfterList()).toBe(1);
    expect(await probesAfterList()).toBe(1);
    await call("GET", "/api/instances?fresh=1");
    expect(fake.probes).toHaveLength(2);
    expect(await probesAfterList()).toBe(2);
  });

  it("shows a member names, models and capabilities only, and never reads the engines afresh for one", async () => {
    const member = { kind: "session", via: "cookie", scopes: ["client"], session: {} } as unknown as RequestAuth;
    const describeInstances = async () => [{ instanceId: "a", driverKind: "fake", displayName: "Fake", models: { default: "m", options: [{ id: "m", label: "M" }] },
      capabilities: { queueing: true }, cli: "/home/owner/bin/fake", cliCandidates: ["/home/owner/bin/fake"], url: "https://llm.internal.example",
      claudeAccount: { configDir: "/home/owner/.claude" }, snapshot: { state: "available", authenticated: true, account: { email: "owner@example.test" } } }];
    const { call, fake } = await serve({ describeInstances } as Partial<InstanceRouteDeps>, member);
    const { instances } = await call("GET", "/api/instances?fresh=1");
    expect(instances).toEqual([{ instanceId: "a", driverKind: "fake", displayName: "Fake", readOnly: true, models: { default: "m", options: [{ id: "m", label: "M" }] },
      capabilities: { queueing: true }, snapshot: { state: "available", authenticated: true } }]);
    expect(fake.probes).toHaveLength(0);
  });
});

describe("whether the server can start a bot", () => {
  it("counts the engines that are available and names none of them", async () => {
    const { call } = await serve({
      describeInstances: async () => [
        { instanceId: "claude", snapshot: { state: "available" } },
        { instanceId: "codex", snapshot: { state: "needs-login" } },
        { instanceId: "custom-1", snapshot: { state: "available" } },
        { instanceId: "broken" },
      ],
    });
    expect(await call("GET", "/api/health/engines")).toEqual({ app: "openmausbot", engines: 2 });
    const none = await serve({ describeInstances: async () => [{ instanceId: "codex", snapshot: { state: "unavailable" } }] });
    expect(await none.call("GET", "/api/health/engines")).toEqual({ app: "openmausbot", engines: 0 });
  });

  it("counts none while the bots' sandbox is required and not running, so an update that leads there is rolled back", async () => {
    const refusing = await serve({ describeInstances: async () => [{ instanceId: "claude", snapshot: { state: "available" } }], boxRefusing: () => true });
    expect(await refusing.call("GET", "/api/health/engines")).toEqual({ app: "openmausbot", engines: 0, sandbox: "refusing" });
  });
});

describe("an engine's check", () => {
  it("goes through the server's tested-AI record, so the welcome's test also settles the new-bot default", async () => {
    const asked: string[] = [];
    const { call } = await serve({ checkInstance: async (instance) => { asked.push(instance.instanceId); return { ok: false, error: "no answer" }; } });
    expect(await call("POST", "/api/instances/a/check", {})).toEqual({ ok: false, error: "no answer" });
    expect(asked).toEqual(["a"]);
  });
});

describe("hiding a provider", () => {
  it("hides a built-in provider, lists it apart, refuses while a bot uses it, and unhides", async () => {
    const persisted: Array<Record<string, { driver: string; hidden?: boolean }>> = [];
    const cfg = { instances: { a: { driver: "fake" }, hermes: { driver: "fake", displayName: "Hermes" } } };
    const bots = [{ id: "pen", modelSelection: { instanceId: "a", model: "m" } }];
    const { call, base } = await serve({
      cfg: cfg as unknown as AppConfig,
      store: { bots, tasks: () => [] } as never,
      persistProviderInstance: async (_id: string, instances: typeof persisted[number]) => {
        persisted.push(structuredClone(instances));
        (cfg as { instances: unknown }).instances = instances;
      },
    });
    const status = async (id: string, body: unknown) => (await fetch(`${base}/api/instances/${id}`, {
      method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    })).status;
    expect(await status("a", { hidden: true })).toBe(409);
    await call("PATCH", "/api/instances/hermes", { hidden: true });
    expect(persisted.at(-1)!.hermes).toMatchObject({ driver: "fake", hidden: true });
    expect((await call("GET", "/api/instances/hidden")).instances).toEqual([{ instanceId: "hermes", driverKind: "fake", displayName: "Hermes" }]);
    await call("PATCH", "/api/instances/hermes", { hidden: false });
    expect(persisted.at(-1)!.hermes).not.toHaveProperty("hidden");
    expect((await call("GET", "/api/instances/hidden")).instances).toEqual([]);
  });
});

describe("removing or hiding an account a conversation uses", () => {
  it("names the conversations that still use it, on Remove and Hide, instead of blaming the bots", async () => {
    const cfg = { instances: { a: { driver: "fake" }, "claude-extra": { driver: "claudeAgent", displayName: "Extra" } } };
    const bots = [{ id: "pen", name: "Pen", modelSelection: { instanceId: "a", model: "m" } }];
    const tasks = [
      { threadId: "t1", title: "Weekly report", modelSelection: { instanceId: "claude-extra", model: "m" } },
      { threadId: "t2", title: "Follows the bot" },
    ];
    const { base } = await serve({
      cfg: cfg as unknown as AppConfig,
      store: { bots, tasks: () => tasks } as never,
      persistProviderInstance: async () => {},
    });
    const response = await fetch(`${base}/api/instances/claude-extra`, { method: "DELETE" });
    expect(response.status).toBe(409);
    const { error } = await response.json() as { error: string };
    expect(error).toContain("\"Weekly report\" (Pen)");
    expect(error).not.toContain("Follows the bot");
    expect(error).not.toContain("bots and default model");
    const hide = await fetch(`${base}/api/instances/claude-extra`, {
      method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ hidden: true }),
    });
    expect(hide.status).toBe(409);
    expect((await hide.json() as { error: string }).error).toContain("\"Weekly report\" (Pen)");
  });
});

describe("the body a route reads", () => {
  const post = (base: string, path: string, size: number) =>
    fetch(`${base}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ payload: "x".repeat(size) }),
    });

  it("is capped on the sign-in completion and CLI probe routes", async () => {
    const { base } = await serve();
    for (const [path, size] of [
      ["/api/instances/a/auth/complete", 9_000],
      ["/api/cli-test", 5_000],
    ] as const) {
      const response = await post(base, path, size);
      expect(response.status, path).toBe(413);
      expect(((await response.json()) as { error?: string }).error, path).toBe("body too large");
    }
  });
});

describe("a CLI path the bots' sandbox cannot see", () => {
  const mountRoots = ["tools/npm", "tools/antigravity-acp", "tools/standalone"];
  const hidden = join(DATA_DIR, "tools", "grok", "grok");

  it("refuses Set CLI for a data-folder path outside the mounted tool folders, and accepts what the box can see", async () => {
    const persisted: unknown[] = [];
    const { base, call } = await serve({
      cliBoxMountRoots: (cli: string) => cli === hidden ? mountRoots : null,
      persistProviderInstance: async (_id: string, instances: unknown) => { persisted.push(structuredClone(instances)); },
    });
    const refused = await fetch(`${base}/api/instances/a`, {
      method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ cli: hidden }),
    });
    expect(refused.status).toBe(400);
    const body = await refused.json() as { error: string; errorKey?: string; errorParams?: Record<string, unknown> };
    expect(body.errorKey).toBe("serverError.instance.cliOutsideBoxMounts");
    expect(body.errorParams).toEqual({ cli: hidden, roots: mountRoots.join(", ") });
    expect(body.error).toContain("tools/npm, tools/antigravity-acp, tools/standalone");
    expect(persisted).toHaveLength(0);

    await call("PATCH", "/api/instances/a", { cli: join(DATA_DIR, "tools", "standalone", "grok", "grok") });
    expect(persisted.at(-1)).toMatchObject({ a: { driver: "fake", config: { cli: join(DATA_DIR, "tools", "standalone", "grok", "grok") } } });
    await call("PATCH", "/api/instances/a", { cli: "" });
    expect(persisted.at(-1)).toMatchObject({ a: { driver: "fake" } });
  });
});
