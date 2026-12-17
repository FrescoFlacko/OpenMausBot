import { execFile } from "node:child_process";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const SCRIPT = fileURLToPath(new URL("./omb-handoff.mjs", import.meta.url));
const TOKEN = "turn-token";
const BOTS = [
  { id: "bot-self", name: "Kiwi", title: "Writer" },
  { id: "bot-ada", name: "Ada", title: "Researcher", status: "available", statusText: "available" },
  { id: "bot-max", name: "Max", busy: true },
];

interface Seen { method: string; url: string; authorization?: string; body: unknown }

let server: Server;
let base: string;
let seen: Seen[];
let answer: (seen: Seen) => { status: number; body: unknown };

function readJson(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const text = Buffer.concat(chunks).toString("utf8");
      resolve(text ? JSON.parse(text) : undefined);
    });
  });
}

beforeEach(async () => {
  seen = [];
  answer = ({ url, method }) => url.startsWith("/api/internal/agents") ? { status: 200, body: { bots: BOTS } }
    : method === "POST" && url === "/api/internal/coordinate-bots" ? { status: 202, body: { id: "a-1", status: "queued" } }
      : { status: 404, body: { error: "no such route" } };
  server = createServer(async (req, res) => {
    const one: Seen = { method: req.method ?? "", url: req.url ?? "", authorization: req.headers.authorization, body: await readJson(req) };
    seen.push(one);
    const { status, body } = answer(one);
    res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

function cli(args: string[], env: Record<string, string | undefined> = {}): Promise<{ code: number; stdout: string; stderr: string }> {
  const turn = { OMB_HARNESS_URL: base, OMB_COMMS_TOKEN: TOKEN, OMB_BOT_ID: "bot-self", OMB_THREAD_ID: "thread-1", ...env };
  const clean = Object.fromEntries(Object.entries({ PATH: process.env.PATH, ...turn }).filter(([, value]) => value !== undefined)) as Record<string, string>;
  return new Promise((resolve) => {
    execFile(process.execPath, [SCRIPT, ...args], { env: clean, encoding: "utf8" }, (error, stdout, stderr) => {
      resolve({ code: error ? Number(error.code ?? 1) : 0, stdout, stderr });
    });
  });
}

describe("omb-handoff", () => {
  it("prints usage for --help without needing a turn", async () => {
    const run = await cli(["--help"], { OMB_HARNESS_URL: undefined, OMB_COMMS_TOKEN: undefined });
    expect(run.code).toBe(0);
    expect(run.stdout).toContain("list-bots");
    expect(run.stdout).toContain("handoff <name-or-id> <message>");
    expect(seen).toEqual([]);
  });

  it.each([
    "http://localhost:8799",
    "https://127.0.0.1:8799",
    "http://127.0.0.1",
    "http://127.0.0.1:0",
    "http://127.0.0.1:70000",
    "http://127.0.0.1:8799/api",
    "http://user@127.0.0.1:8799",
    "http://127.0.0.1.evil.example:8799",
    "http://10.0.0.5:8799",
  ])("refuses the non-loopback harness URL %s before sending the token", async (url) => {
    const run = await cli(["list-bots"], { OMB_HARNESS_URL: url });
    expect(run.code).toBe(2);
    expect(run.stderr).toContain("OMB_HARNESS_URL must be http://127.0.0.1:<port>");
    expect(seen).toEqual([]);
  });

  it("refuses to run without a token or bot id", async () => {
    const run = await cli(["list-bots"], { OMB_COMMS_TOKEN: "" });
    expect(run.code).toBe(2);
    expect(run.stderr).toContain("OMB_COMMS_TOKEN and OMB_BOT_ID must be set");
    expect(seen).toEqual([]);
  });

  it("lists teammates with the turn's bearer, leaving the bot itself out", async () => {
    const run = await cli(["list-bots"]);
    expect(run.code).toBe(0);
    expect(seen).toEqual([{ method: "GET", url: "/api/internal/agents?self=bot-self", authorization: `Bearer ${TOKEN}`, body: undefined }]);
    expect(run.stdout).toContain("- Ada — Researcher [id: bot-ada]");
    expect(run.stdout).toContain("- Max [id: bot-max, busy]");
    expect(run.stdout).not.toContain("bot-self");
  });

  it("lists teammates as JSON", async () => {
    const run = await cli(["list-bots", "--json"]);
    expect(JSON.parse(run.stdout)).toEqual([
      { id: "bot-ada", name: "Ada", role: "Researcher", busy: false },
      { id: "bot-max", name: "Max", role: null, busy: true },
    ]);
  });

  it("hands off to a teammate named in any case, joining the message words", async () => {
    const run = await cli(["handoff", "@ada", "Check", "the Q3 numbers"]);
    expect(run.code).toBe(0);
    expect(seen.at(-1)).toEqual({
      method: "POST", url: "/api/internal/coordinate-bots", authorization: `Bearer ${TOKEN}`,
      body: { botIds: ["bot-ada"], message: "Check the Q3 numbers" },
    });
    expect(run.stdout).toContain("Handed off to Ada [id: bot-ada]");
    expect(run.stdout).toContain('"id":"a-1"');
  });

  it("hands off by id, as a consult in a new thread", async () => {
    const run = await cli(["handoff", "bot-max", "Which option?", "--consult", "--new-thread"]);
    expect(run.code).toBe(0);
    expect(seen.at(-1)?.body).toEqual({ botIds: ["bot-max"], message: "Which option?", consult: true, thread: "new" });
  });

  it("refuses a name that matches no reachable teammate", async () => {
    const run = await cli(["handoff", "Zed", "hello"]);
    expect(run.code).toBe(1);
    expect(run.stderr).toContain('No teammate "Zed" is reachable');
    expect(seen.some((one) => one.method === "POST")).toBe(false);
  });

  it("refuses a hand-off to itself", async () => {
    const run = await cli(["handoff", "Kiwi", "hello"]);
    expect(run.code).toBe(1);
    expect(seen.some((one) => one.method === "POST")).toBe(false);
  });

  it("asks for a message", async () => {
    const run = await cli(["handoff", "Ada"]);
    expect(run.code).toBe(2);
    expect(run.stderr).toContain("handoff needs a teammate's name or id and a message");
  });

  it("passes on the harness's refusal", async () => {
    answer = ({ url }) => url.startsWith("/api/internal/agents") ? { status: 200, body: { bots: BOTS } }
      : { status: 403, body: { error: "the hand-off command can only list teammates, hand them work and read assignment status" } };
    const run = await cli(["handoff", "Ada", "hello"]);
    expect(run.code).toBe(1);
    expect(run.stderr).toContain("omb-handoff: the hand-off command can only list teammates");
  });

  it("reports an unreachable harness", async () => {
    const closed = base;
    await new Promise<void>((resolve) => server.close(() => resolve()));
    server = createServer();
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const run = await cli(["list-bots"], { OMB_HARNESS_URL: closed });
    expect(run.code).toBe(1);
    expect(run.stderr).toContain(`Could not reach OpenMausBot at ${closed}`);
  });

  it("rejects an unknown command or option", async () => {
    expect((await cli(["dance"])).code).toBe(2);
    expect((await cli(["list-bots", "--loud"])).code).toBe(2);
  });
});
