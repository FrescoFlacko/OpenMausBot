// Part 11 of the server's HTTP API suite; the fixture (one server per file) is server/testing/index-fixture.ts.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { BASE, api, asPairedPerson, drainSharedServer, fakeClaudeDump, home, readJsonFileWhenReady, useIndexServer } from "./testing/index-fixture.ts";
useIndexServer();

describe("harness HTTP API", () => {
  afterEach(drainSharedServer);

  it("refuses to delete a bot while one of its routines is active", async () => {
    const bot = (await api("POST", "/api/bots", {
      modelSelection: { instanceId: "claude", model: "claude-sonnet-5" },
      requireAvailableModel: true,
    })).body.bot;
    const routine = (await api("POST", "/api/routines", {
      name: "Deletion safety routine",
      prompt: "Keep running until interrupted.",
      botId: bot.id,
      runOn: "maus",
      enabled: false,
      schedule: { type: "daily", time: "10:00", weekdays: [1] },
    })).body.routine;
    let runId = "";
    try {
      rmSync(fakeClaudeDump, { force: true });
      const queued = await api("POST", `/api/routines/${routine.id}/run`);
      expect(queued.status).toBe(201);
      runId = queued.body.run.id;
      await expect.poll(async () => {
        const runs = (await api("GET", "/api/routines")).body.runs;
        return runs.find((run: { id: string }) => run.id === runId)?.status;
      }, { timeout: 5_000 }).toBe("running");

      const deletion = await api("DELETE", `/api/bots/${bot.id}`);
      expect(deletion.status).toBe(409);
      expect(deletion.body.error).toMatch(/active routine/i);
      expect((await api("GET", "/api/bots?messages=0")).body.bots.some(
        (candidate: { id: string }) => candidate.id === bot.id,
      )).toBe(true);
    } finally {
      if (runId) await api("POST", `/api/routine-runs/${runId}/cancel`).catch(() => undefined);
      await api("DELETE", `/api/routines/${routine.id}`).catch(() => undefined);
      await api("DELETE", `/api/bots/${bot.id}`).catch(() => undefined);
    }
  });

  it("stops a local bot's exact channel and routine work through the emergency endpoint", async () => {
    const bot = (await api("POST", "/api/bots", {
      modelSelection: { instanceId: "claude", model: "claude-sonnet-5" },
      requireAvailableModel: true,
    })).body.bot;
    // Dispatch with computer off so every CI host runs the same hanging provider, then mark the bot local just before the action.
    expect((await api("PATCH", `/api/bots/${bot.id}`, { computer: "off" })).status).toBe(200);
    const room = (await api("POST", "/api/groups", {
      name: "Emergency stop room",
      memberIds: [bot.id],
      setup: { bulletin: "", defaultResponder: { kind: "member", botId: bot.id } },
    })).body.group;
    let routineId = "";
    let runId = "";
    try {
      rmSync(fakeClaudeDump, { force: true });
      expect((await api("POST", `/api/groups/${room.id}/messages`, { text: "work in this channel" })).status).toBe(202);
      await expect.poll(() => existsSync(fakeClaudeDump), { timeout: 5_000 }).toBe(true);
      expect((await api("PATCH", `/api/bots/${bot.id}`, { computer: "local" })).status).toBe(200);
      expect((await api("POST", "/api/local-computer/interrupt", {})).status).toBe(200);
      await expect.poll(async () => {
        const group = (await api("GET", "/api/bots?messages=0")).body.groups.find(
          (candidate: { id: string }) => candidate.id === room.id,
        );
        return group?.working;
      }, { timeout: 5_000 }).toBe(false);
      expect((await api("PATCH", `/api/bots/${bot.id}`, { computer: "off" })).status).toBe(200);

      const routine = await api("POST", "/api/routines", {
        name: "Emergency stop routine",
        prompt: "Keep running until interrupted.",
        botId: bot.id,
        runOn: "maus",
        enabled: false,
        schedule: { type: "daily", time: "10:00", weekdays: [1] },
      });
      expect(routine.status).toBe(201);
      routineId = routine.body.routine.id;
      rmSync(fakeClaudeDump, { force: true });
      const queued = await api("POST", `/api/routines/${routineId}/run`);
      expect(queued.status).toBe(201);
      runId = queued.body.run.id;
      await expect.poll(() => existsSync(fakeClaudeDump), { timeout: 5_000 }).toBe(true);
      await expect.poll(async () => {
        const runs = (await api("GET", "/api/routines")).body.runs;
        return runs.find((run: { id: string }) => run.id === runId)?.status;
      }, { timeout: 5_000 }).toBe("running");

      expect((await api("PATCH", `/api/bots/${bot.id}`, { computer: "local" })).status).toBe(200);
      expect((await api("POST", "/api/local-computer/interrupt", {})).status).toBe(200);
      await expect.poll(async () => {
        const runs = (await api("GET", "/api/routines")).body.runs;
        return runs.find((run: { id: string }) => run.id === runId)?.status;
      }, { timeout: 5_000 }).toBe("cancelled");
    } finally {
      if (runId) await api("POST", `/api/routine-runs/${runId}/cancel`).catch(() => undefined);
      if (routineId) await api("DELETE", `/api/routines/${routineId}`).catch(() => undefined);
      await api("POST", `/api/groups/${room.id}/interrupt`, {}).catch(() => undefined);
      await api("DELETE", `/api/groups/${room.id}`).catch(() => undefined);
      await api("DELETE", `/api/bots/${bot.id}`).catch(() => undefined);
    }
  });

  it("releases a room bot when preparing its saved browser fails, then allows retry", async () => {
    const bot = (await api("POST", "/api/bots")).body.bot;
    const failureMarker = join(home, "browser-clear-fails");
    let room: any;
    try {
      expect((await api("PATCH", "/api/config", {
        features: { browser: true }, browserProfiles: [{ id: "prep-failure", name: "Preparation failure" }],
      })).status).toBe(200);
      expect((await api("PATCH", `/api/bots/${bot.id}`, {
        browserProfile: "prep-failure", modelSelection: { instanceId: "claude", model: "claude-sonnet-5" },
      })).status).toBe(200);
      room = (await api("POST", "/api/groups", {
        name: "Browser setup failure", memberIds: [bot.id],
        setup: { bulletin: "", defaultResponder: { kind: "member", botId: bot.id } },
      })).body.group;
      writeFileSync(failureMarker, "fail only this fixture's browser close");
      rmSync(fakeClaudeDump, { force: true });
      expect((await api("POST", `/api/groups/${room.id}/messages`, { text: "Check the website" })).status).toBe(202);
      await expect.poll(() => readFileSync(join(home, "browser-calls.jsonl"), "utf8").includes('"session":"prep-failure"')).toBe(true);
      await expect.poll(async () => {
        const current = (await api("GET", "/api/bots?messages=20")).body;
        const member = current.bots.find((candidate: { id: string }) => candidate.id === bot.id);
        const group = current.groups.find((candidate: { id: string }) => candidate.id === room.id);
        return { busy: member?.busy, working: group?.working, failed: group?.messages.some(
          (message: { tool?: { name?: string } }) => message.tool?.name?.includes("Could not safely prepare saved browser logins"),
        ) };
      }, { timeout: 5_000 }).toEqual({ busy: false, working: false, failed: true });
      expect(existsSync(fakeClaudeDump)).toBe(false);
      rmSync(failureMarker, { force: true });
      expect((await api("POST", `/api/groups/${room.id}/messages`, { text: "Retry the website" })).status).toBe(202);
      await expect.poll(async () => existsSync(fakeClaudeDump) ? "dispatched" : (await api("GET", "/api/bots?messages=20")).body.groups
        .find((candidate: { id: string }) => candidate.id === room.id)?.messages
        .filter((message: { tool?: unknown }) => message.tool).map((message: { tool: { name: string } }) => message.tool.name),
      { timeout: 5_000 }).toBe("dispatched");
    } finally {
      rmSync(failureMarker, { force: true });
      try {
        if (room) {
          await api("POST", `/api/groups/${room.id}/interrupt`, {}).catch(() => undefined);
          await expect.poll(async () => {
            const current = (await api("GET", "/api/bots?messages=20")).body;
            const member = current.bots.find((candidate: { id: string }) => candidate.id === bot.id);
            const group = current.groups.find((candidate: { id: string }) => candidate.id === room.id);
            return { busy: member?.busy, working: group?.working };
          }, { timeout: 5_000 }).toEqual({ busy: false, working: false });
        }
      } finally {
        const configCleanup = await api("PATCH", "/api/config", { features: { browser: false }, browserProfiles: [] });
        if (room) await api("DELETE", `/api/groups/${room.id}`).catch(() => undefined);
        const botCleanup = await api("DELETE", `/api/bots/${bot.id}`);
        expect(configCleanup.status, JSON.stringify(configCleanup.body)).toBe(200);
        expect(botCleanup.status, JSON.stringify(botCleanup.body)).toBe(200);
      }
    }
  });

  it.skipIf(process.platform === "win32").each([
    { mode: "size", sizes: [8 * 1024 ** 3 + 1], message: "Uploads are limited to 8 GiB per file.", status: 200 },
    { mode: "batch", sizes: [4 * 1024 ** 3, 4 * 1024 ** 3 + 1], message: "Uploads are limited to 8 GiB per batch.", status: 200 },
    { mode: "changed", sizes: [1024], message: expect.stringContaining("changed while staging"), status: 200 },
    { mode: "stop", sizes: [1024], message: expect.stringContaining("turn has already ended"), status: 401 },
    { mode: "disk", sizes: [1024], message: expect.stringMatching(/ENOTDIR|EEXIST/), status: 500 },
  ])("returns the correct browser upload result for $mode", async ({ mode, sizes, message, status }) => {
    const bot = (await api("POST", "/api/bots")).body.bot;
    const gate = join(home, "browser-upload-read-gate");
    const folder = join(home, ".openmausbot", "browser-uploads");
    const backup = folder + ".backup";
    let blockedFolder = false;
    let pending: Promise<Response> | undefined;
    try {
      expect((await api("PATCH", "/api/config", {
        features: { browser: true }, browserEngine: { engine: "chrome" },
      })).status).toBe(200);
      expect((await api("PATCH", `/api/bots/${bot.id}`, {
        approvalMode: "auto", modelSelection: { instanceId: "claude", model: "claude-sonnet-5" },
      })).status).toBe(200);
      const workspace = join(home, ".openmausbot", "workspaces", bot.id);
      mkdirSync(workspace, { recursive: true });
      const files = sizes.map((size, i) => {
        const file = join(workspace, `upload-${i}.bin`);
        writeFileSync(file, "");
        truncateSync(file, size);
        return file;
      });
      rmSync(fakeClaudeDump, { force: true });
      expect((await api("POST", `/api/bots/${bot.id}/messages`, { text: "Upload the synthetic files." })).status).toBe(202);
      const dump = await readJsonFileWhenReady(fakeClaudeDump) as {
        mcpConfig: { mcpServers: { browser: { env: Record<string, string> } } };
      };
      if (mode === "disk") {
        if (existsSync(folder)) renameSync(folder, backup);
        writeFileSync(folder, "not a directory");
        blockedFolder = true;
      }
      if (mode === "changed" || mode === "stop") writeFileSync(gate, files[0]!);
      pending = fetch(`${BASE}/api/internal/browser/mcp`, {
        method: "POST", headers: {
          "content-type": "application/json",
          authorization: `Bearer ${dump.mcpConfig.mcpServers.browser.env.OMB_MCP_TOKEN_BROWSER}`,
        },
        body: JSON.stringify({ method: "tools/call", params: { name: "agent_browser_upload", arguments: { files } } }),
      });
      if (mode === "changed" || mode === "stop") {
        await expect.poll(() => existsSync(gate + ".entered")).toBe(true);
        truncateSync(files[0]!, 0);
        if (mode === "stop") expect((await api("POST", `/api/bots/${bot.id}/interrupt`, {})).status).toBe(200);
        writeFileSync(gate + ".release", "");
      }
      const response = await pending;
      const body = await response.json();
      expect({ status: response.status, body }).toEqual({
        status, body: status === 200 ? { result: { isError: true, content: [{ type: "text", text: message }] } } : { error: message },
      });
    } finally {
      writeFileSync(gate + ".release", "");
      await api("POST", `/api/bots/${bot.id}/interrupt`, {}).catch(() => undefined);
      await pending?.catch(() => undefined);
      for (const file of [gate, gate + ".entered", gate + ".release"]) rmSync(file, { force: true });
      if (blockedFolder) {
        rmSync(folder, { force: true });
        if (existsSync(backup)) renameSync(backup, folder);
      }
      await api("PATCH", "/api/config", { features: { browser: false }, browserEngine: { engine: "agent-browser" } }).catch(() => undefined);
      await api("DELETE", `/api/bots/${bot.id}`).catch(() => undefined);
    }
  });

  it("does not remove a browser profile from a bot whose turn is active", async () => {
    const bot = (await api("POST", "/api/bots")).body.bot;
    try {
      expect((await api("PATCH", "/api/config", {
        browserProfiles: [{ id: "active", name: "Active" }],
      })).status).toBe(200);
      expect((await api("PATCH", `/api/bots/${bot.id}`, {
        browserProfile: "active",
        modelSelection: { instanceId: "claude", model: "claude-sonnet-5" },
      })).status).toBe(200);
      expect((await api("POST", `/api/bots/${bot.id}/messages`, { text: "keep working" })).status).toBe(202);
      await expect.poll(async () => {
        const state = (await api("GET", "/api/bots")).body;
        return state.bots.find((candidate: { id: string }) => candidate.id === bot.id)?.busy;
      }, { timeout: 5_000 }).toBe(true);

      const blocked = await api("PATCH", "/api/config", { browserProfiles: [] });
      expect(blocked.status).toBe(409);
      expect(blocked.body.error).toMatch(/stop .* turn/i);
      const switched = await api("PATCH", `/api/bots/${bot.id}`, { browserProfile: null });
      expect(switched.status).toBe(409);
      expect(switched.body.error).toMatch(/stop this bot's turn before changing its browser profile/i);
      const state = (await api("GET", "/api/bots")).body;
      expect(state.bots.find((candidate: { id: string }) => candidate.id === bot.id)?.browserProfile).toBe("active");
    } finally {
      await api("POST", `/api/bots/${bot.id}/interrupt`, {}).catch(() => undefined);
      await expect.poll(async () => {
        const state = (await api("GET", "/api/bots")).body;
        return state.bots.find((candidate: { id: string }) => candidate.id === bot.id)?.busy;
      }, { timeout: 5_000 }).toBeFalsy();
      await api("DELETE", `/api/bots/${bot.id}`).catch(() => undefined);
      await api("PATCH", "/api/config", { browserProfiles: [] }).catch(() => undefined);
    }
  });

  it("rechecks profile use after awaited provider validation before deleting it", async () => {
    const bot = (await api("POST", "/api/bots")).body.bot;
    try {
      expect((await api("PATCH", "/api/config", {
        browserProfiles: [{ id: "late-claim", name: "Late claim" }],
      })).status).toBe(200);
      expect((await api("PATCH", `/api/bots/${bot.id}`, {
        browserProfile: "late-claim",
        computer: "off",
        modelSelection: { instanceId: "claude", model: "claude-sonnet-5" },
      })).status).toBe(200);

      // The Boat stub holds this credential check for 150 ms: the profile becomes active while validation runs.
      const removing = api("PATCH", "/api/config", {
        box: { token: "box_slow" },
        browserProfiles: [],
      });
      await new Promise((resolve) => setTimeout(resolve, 30));
      expect((await api("POST", `/api/bots/${bot.id}/messages`, { text: "start during validation" })).status).toBe(202);
      await expect.poll(async () => {
        const state = (await api("GET", "/api/bots")).body;
        return state.bots.find((candidate: { id: string }) => candidate.id === bot.id)?.busy;
      }, { timeout: 5_000 }).toBe(true);

      const blocked = await removing;
      expect(blocked.status).toBe(409);
      expect(blocked.body.error).toMatch(/stop .* turn/i);
      const state = (await api("GET", "/api/bots")).body;
      expect(state.bots.find((candidate: { id: string }) => candidate.id === bot.id)?.browserProfile).toBe("late-claim");
      expect((await api("GET", "/api/config")).body.browserProfiles).toContainEqual({
        id: "late-claim",
        name: "Late claim",
      });
    } finally {
      await api("POST", `/api/bots/${bot.id}/interrupt`, {}).catch(() => undefined);
      await expect.poll(async () => {
        const state = (await api("GET", "/api/bots")).body;
        return state.bots.find((candidate: { id: string }) => candidate.id === bot.id)?.busy;
      }, { timeout: 5_000 }).toBeFalsy();
      await api("DELETE", `/api/bots/${bot.id}`).catch(() => undefined);
      await api("PATCH", "/api/config", { browserProfiles: [] }).catch(() => undefined);
    }
  });

  it("gives a hold back by its lease after the conversation it was taken through is deleted", async () => {
    const bot = (await api("POST", "/api/bots")).body.bot;
    const lease = "viewer-lease-0123456789";
    try {
      const task = (await api("POST", `/api/bots/${bot.id}/tasks`, { title: "Short-lived" })).body.task;
      const control = `/api/bots/${bot.id}/computer/control?threadId=${task.threadId}`;
      expect((await api("POST", control, { action: "take", controlLeaseId: lease })).body).toMatchObject({ held: true, owned: true });
      expect((await api("DELETE", `/api/bots/${bot.id}/tasks/${task.threadId}`)).status).toBe(200);
      expect((await api("GET", control)).status).toBe(404);
      expect((await api("POST", control, { action: "take" })).status).toBe(404);
      expect((await api("POST", control, { action: "release" })).status).toBe(404);
      const released = await api("POST", control, { action: "release", controlLeaseId: lease });
      expect(released.status).toBe(200);
      expect(released.body).toMatchObject({ held: false, released: true });
    } finally {
      await api("POST", `/api/bots/${bot.id}/computer/control`, { action: "release" }).catch(() => undefined);
      await api("DELETE", `/api/bots/${bot.id}`).catch(() => undefined);
    }
  });

  it("hands out a Local VM's viewer only to the lease holding the computer, once the VM is ready", async () => {
    const previous = (await api("GET", "/api/config")).body.localVm;
    const bot = (await api("POST", "/api/bots")).body.bot;
    const lease = "phone-lease-0123456789";
    const join = (controlLeaseId = lease) =>
      api("POST", `/api/bots/${bot.id}/local-computer/join?controlLeaseId=${controlLeaseId}`, {});
    try {
      expect((await api("PATCH", "/api/config", { localVm: { ...previous, mode: "per-bot" } })).status).toBe(200);
      expect((await api("POST", `/api/bots/${bot.id}/local-computer/join`, {})).status).toBe(400);
      const unheld = await join();
      expect(unheld.status).toBe(409);
      expect(unheld.body.error).toMatch(/take control/i);

      expect((await api("POST", `/api/bots/${bot.id}/computer/control`, { action: "take" })).status).toBe(200);
      expect((await join()).status).toBe(409);
      expect((await api("POST", `/api/bots/${bot.id}/computer/control`, { action: "check", controlLeaseId: lease })).body)
        .toMatchObject({ held: true, owned: false });
      expect((await api("POST", `/api/bots/${bot.id}/computer/control`, { action: "release" })).status).toBe(200);

      expect((await api("POST", `/api/bots/${bot.id}/computer/control`, { action: "take", controlLeaseId: lease })).body)
        .toMatchObject({ held: true, owned: true });
      expect((await api("POST", `/api/bots/${bot.id}/computer/control`, { action: "check", controlLeaseId: lease })).body)
        .toMatchObject({ held: true, owned: true });
      // This suite's container runtime is unavailable, so the VM is never ready.
      const notReady = await join();
      expect(notReady.status).toBe(409);
      expect(notReady.body.joinUrl).toBeUndefined();

      await api("POST", `/api/bots/${bot.id}/computer/control`, { action: "release", controlLeaseId: lease });
      expect((await api("POST", `/api/bots/${bot.id}/computer/control`, { action: "check", controlLeaseId: lease })).body)
        .toMatchObject({ held: false, owned: false });
      expect((await api("POST", "/api/bots/no-such-bot/local-computer/join", {})).status).toBe(404);
    } finally {
      await api("POST", `/api/bots/${bot.id}/computer/control`, { action: "release" }).catch(() => undefined);
      await api("PATCH", "/api/config", { localVm: previous }).catch(() => undefined);
      await api("DELETE", `/api/bots/${bot.id}`).catch(() => undefined);
    }
  });

  it("lets a phone paired directly with Full access ask for the Local VM desktop under its lease, and nobody else", async () => {
    const previous = (await api("GET", "/api/config")).body.localVm;
    const bot = (await api("POST", "/api/bots")).body.bot;
    const lease = "phone-lease-0123456789";
    const owner = await asPairedPerson("Owner's phone");
    const chatOnlyWindow = await api("POST", "/api/auth/pairing", { scopes: ["client"] });
    const chatOnlyPaired = await fetch(`${BASE}/api/auth/pair`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code: chatOnlyWindow.body.code }),
    });
    const chatOnlyToken = ((await chatOnlyPaired.json()) as any).token as string;
    const asChatOnly = async (method: string, path: string, payload?: unknown) => {
      const res = await fetch(`${BASE}${path}`, {
        method, headers: { authorization: `Bearer ${chatOnlyToken}`, ...(payload ? { "content-type": "application/json" } : {}) },
        body: payload ? JSON.stringify(payload) : undefined,
      });
      return { status: res.status, body: await res.json() as any };
    };
    const join = `/api/bots/${bot.id}/local-computer/join?controlLeaseId=${lease}`;
    const target = `local/bot-${createHash("sha256").update(bot.id).digest("hex")}`;
    const proxy = `/api/desktop-viewer/${target}?botId=${bot.id}&controlLeaseId=${lease}`;
    try {
      expect((await api("PATCH", "/api/config", { localVm: { ...previous, mode: "per-bot" } })).status).toBe(200);
      expect((await asChatOnly("POST", `/api/bots/${bot.id}/computer/control`, { action: "take", controlLeaseId: lease })).status).toBe(403);
      expect((await asChatOnly("POST", join, {})).status).toBe(403);
      expect((await asChatOnly("GET", proxy)).status).toBe(403);
      expect((await asChatOnly("POST", `/api/bots/${bot.id}/computer/viewer-close`, {})).status).toBe(403);

      const unheld = await owner.call("POST", join, {});
      expect(unheld.status).toBe(409);
      expect(unheld.body.error).toMatch(/take control/i);
      const unheldProxy = await owner.call("GET", proxy);
      expect(unheldProxy.status).toBe(409);
      expect(unheldProxy.body.error).toMatch(/take control/i);

      expect((await owner.call("POST", `/api/bots/${bot.id}/computer/control`, { action: "take", controlLeaseId: lease })).body)
        .toMatchObject({ held: true, owned: true });
      const notReady = await owner.call("POST", join, {});
      expect(notReady.status).toBe(409);
      expect(notReady.body.error).not.toMatch(/take control/i);
      expect(notReady.body.joinUrl).toBeUndefined();
      expect(notReady.body.socketPath).toBeUndefined();
      const boundProxy = await owner.call("GET", proxy);
      expect(boundProxy.status).toBe(409);
      expect(boundProxy.body.error).not.toMatch(/take control/i);
      expect((await owner.call("GET", `/api/desktop-viewer/${target}?botId=${bot.id}&controlLeaseId=phone-lease-9876543210`)).status).toBe(409);

      expect((await owner.call("POST", `/api/bots/${bot.id}/computer/viewer-close`, {})).body).toEqual({ closed: false });
      await owner.call("POST", `/api/bots/${bot.id}/computer/control`, { action: "release", controlLeaseId: lease });
      expect((await owner.call("GET", proxy)).status).toBe(409);
    } finally {
      await api("POST", `/api/bots/${bot.id}/computer/control`, { action: "release" }).catch(() => undefined);
      await api("PATCH", "/api/config", { localVm: previous }).catch(() => undefined);
      await api("DELETE", `/api/bots/${bot.id}`).catch(() => undefined);
    }
  });

  it.each([
    { testedMode: "shared", refusal: expect.not.stringMatching(/take control|pool mode|per-bot Local VM/i) },
    { testedMode: "pool", refusal: "Phone control is not available in pool mode. Select shared or per-bot mode in Settings → Desktops & browser." },
  ])("answers Local VM phone joins in $testedMode mode for direct and companion callers past the mode check only when it is not pool", async ({ testedMode, refusal }) => {
    const { mode, maxInstances } = (await api("GET", "/api/config")).body.localVm;
    const previous = { mode, maxInstances };
    const bot = (await api("POST", "/api/bots")).body.bot;
    const owner = await asPairedPerson("Pool viewer phone");
    const lease = "phone-pool-lease-0123456789";
    try {
      expect((await api("PATCH", "/api/config", { localVm: { ...previous, mode: testedMode } })).status).toBe(200);
      expect((await owner.call("POST", `/api/bots/${bot.id}/computer/control`, { action: "take", controlLeaseId: lease })).body.owned).toBe(true);
      const join = `/api/bots/${bot.id}/local-computer/join?controlLeaseId=${lease}`;
      // This suite's container runtime is unavailable, so a join past the mode and lease checks stops at readiness.
      for (const response of [await owner.call("POST", join, {}), await api("POST", join, {})]) {
        expect(response.status).toBe(409);
        expect(response.body.error).toEqual(refusal);
        expect(response.body.joinUrl).toBeUndefined();
        expect(response.body.socketPath).toBeUndefined();
        expect(response.body.password).toBeUndefined();
      }
    } finally {
      await api("POST", `/api/bots/${bot.id}/computer/control`, { action: "release", controlLeaseId: lease });
      await api("PATCH", "/api/config", { localVm: previous });
      await api("DELETE", `/api/bots/${bot.id}`);
    }
  });

  it("keeps shared Local VM mode by default and resolves isolated targets per bot when enabled", async () => {
    const first = (await api("POST", "/api/bots")).body.bot;
    const second = (await api("POST", "/api/bots")).body.bot;
    const before = await api("GET", "/api/config");
    expect(before.body.localVm).toEqual({ mode: "shared", maxInstances: 2, idleTimeoutMinutes: 480, preserveInstalledApps: false });

    const shared = await api("GET", `/api/bots/${first.id}/local-computer`);
    expect(shared.status).toBe(200);
    expect(shared.body).toMatchObject({ mode: "shared", target_key: "shared" });

    const saved = await api("PATCH", "/api/config", {
      localVm: { mode: "per-bot", maxInstances: 5 },
    });
    expect(saved.status).toBe(200);
    expect(saved.body.localVm).toEqual({ mode: "per-bot", maxInstances: 5, idleTimeoutMinutes: 480, preserveInstalledApps: false });

    const [firstStatus, secondStatus] = await Promise.all([
      api("GET", `/api/bots/${first.id}/local-computer`),
      api("GET", `/api/bots/${second.id}/local-computer`),
    ]);
    expect(firstStatus.body).toMatchObject({ mode: "per-bot", max_instances: 5 });
    expect(secondStatus.body).toMatchObject({ mode: "per-bot", max_instances: 5 });
    expect(firstStatus.body.target_key).not.toBe(secondStatus.body.target_key);
    expect(firstStatus.body.container_name).not.toBe(secondStatus.body.container_name);
    expect(firstStatus.body.workspace_path).not.toBe(secondStatus.body.workspace_path);

    const inventory = await fetch(`${BASE}/api/local-computer/instances`);
    expect(inventory.status).toBe(200);
    expect(inventory.headers.get("cache-control")).toBe("private, no-store");
    const inventoryBody = await inventory.json() as any;
    expect(inventoryBody).toMatchObject({
      maxInstances: 5,
      instances: expect.any(Array),
      available: expect.any(Boolean),
    });
    for (const instance of inventoryBody.instances) {
      expect(Object.keys(instance).sort()).toEqual([
        "botId",
        "container",
        "destination",
        "inUse",
        "managed",
        "name",
        "problem",
        "ready",
      ]);
    }
    expect(JSON.stringify(inventoryBody)).not.toMatch(/viewer_url|workspace_path|container_name|target_key/);

    const invalid = await api("PATCH", "/api/config", { localVm: { maxInstances: 9 } });
    expect(invalid.status).toBe(400);
    expect(invalid.body.error).toContain("localVm.maxInstances");

    const disk = JSON.parse(readFileSync(join(home, ".openmausbot", "config.json"), "utf8"));
    expect(disk.localVm).toEqual({ mode: "per-bot", maxInstances: 5, idleTimeoutMinutes: 480, preserveInstalledApps: false });
    await api("PATCH", "/api/config", { localVm: { mode: "shared", maxInstances: 2 } });
  });

  it("keeps the config-file VPS desktop idle timeout apart from the private desktop's and out of the app's settings", async () => {
    const get = async () => (await api("GET", "/api/config")).body;
    expect((await get()).vpsIdle).toBeUndefined();
    try {
      for (const timeoutMinutes of [4, 1441, 5.5, "5", null]) {
        expect((await api("PATCH", "/api/config", { vpsIdle: { timeoutMinutes } })).status).toBe(400);
      }
      const saved = await api("PATCH", "/api/config", { vpsIdle: { timeoutMinutes: 5 } });
      expect(saved.status).toBe(200);
      expect(saved.body).toMatchObject({ localVm: { idleTimeoutMinutes: 480 } });
      expect(saved.body.vpsIdle).toBeUndefined();
      await api("PATCH", "/api/config", { localVm: { idleTimeoutMinutes: 30 } });
      expect(await get()).toMatchObject({ localVm: { idleTimeoutMinutes: 30 } });
      expect(JSON.parse(readFileSync(join(home, ".openmausbot", "config.json"), "utf8")).vpsIdle).toEqual({ timeoutMinutes: 5 });
    } finally {
      await api("PATCH", "/api/config", { vpsIdle: { timeoutMinutes: 480 }, localVm: { idleTimeoutMinutes: 480 } });
    }
  });

  it("validates, persists and applies the Local VM idle timeout in shared and per-bot modes", async () => {
    const bot = (await api("POST", "/api/bots")).body.bot;
    try {
      const shared = await api("GET", `/api/bots/${bot.id}/local-computer`);
      expect(shared.status).toBe(200);
      expect(shared.body).toMatchObject({ mode: "shared", idle_timeout_ms: 480 * 60_000 });

      for (const idleTimeoutMinutes of [0, 4, 1.5, 1441, "30", null]) {
        const invalid = await api("PATCH", "/api/config", { localVm: { idleTimeoutMinutes } });
        expect(invalid.status).toBe(400);
        expect(invalid.body.error).toContain("localVm.idleTimeoutMinutes");
      }

      const saved = await api("PATCH", "/api/config", { localVm: { idleTimeoutMinutes: 30 } });
      expect(saved.status).toBe(200);
      expect(saved.body.localVm).toEqual({ mode: "shared", maxInstances: 2, idleTimeoutMinutes: 30, preserveInstalledApps: false });
      expect((await api("GET", "/api/config")).body.localVm.idleTimeoutMinutes).toBe(30);
      expect((await api("GET", "/api/local-computer")).body.idle_timeout_ms).toBe(30 * 60_000);

      const disk = JSON.parse(readFileSync(join(home, ".openmausbot", "config.json"), "utf8"));
      expect(disk.localVm).toMatchObject({ idleTimeoutMinutes: 30 });

      expect((await api("PATCH", "/api/config", { localVm: { mode: "per-bot" } })).status).toBe(200);
      const perBot = await api("GET", `/api/bots/${bot.id}/local-computer`);
      expect(perBot.body).toMatchObject({ mode: "per-bot", idle_timeout_ms: 30 * 60_000 });
    } finally {
      await api("PATCH", "/api/config", { localVm: { mode: "shared", maxInstances: 2, idleTimeoutMinutes: 480 } }).catch(() => undefined);
      await api("DELETE", `/api/bots/${bot.id}`).catch(() => undefined);
    }
  });
});
