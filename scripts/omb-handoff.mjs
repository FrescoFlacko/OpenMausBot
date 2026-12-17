#!/usr/bin/env node
// Reaches a bot's OpenMausBot teammates from its own shell, with no MCP server: GitHub Copilot org policies may allow
// only the MCP servers they list. Node built-ins only.
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

const USAGE = `Usage: node "$OMB_HANDOFF_BIN" <command>

Commands:
  list-bots [--json]                     List the teammates you can reach (name, id, role).
  handoff <name-or-id> <message> [--consult] [--new-thread]
                                         Hand work or a question to one teammate. Their answer
                                         resumes you, so end your turn after handing off.
                                         --consult: ask for advice, not work.
                                         --new-thread: give them the job in a fresh thread.
  --help                                 Show this help.

Reads OMB_HARNESS_URL (http://127.0.0.1:<port>), OMB_COMMS_TOKEN, OMB_BOT_ID and OMB_THREAD_ID,
which OpenMausBot sets for a bot's turn.`;

const LIST_TIMEOUT_MS = 30_000;
const HANDOFF_TIMEOUT_MS = 120_000;

class UsageError extends Error {}

/** Security: the token is only ever sent to this machine's OpenMausBot, never to a URL a prompt could plant. */
export function loopbackHarnessUrl(value) {
  const match = /^http:\/\/127\.0\.0\.1:(\d{1,5})\/?$/.exec(value ?? "");
  const port = match ? Number(match[1]) : 0;
  if (port < 1 || port > 65_535) {
    throw new UsageError("OMB_HARNESS_URL must be http://127.0.0.1:<port>. Run this from a bot's turn in OpenMausBot.");
  }
  return `http://127.0.0.1:${port}`;
}

function turnEnv(env) {
  const base = loopbackHarnessUrl(env.OMB_HARNESS_URL);
  const token = env.OMB_COMMS_TOKEN?.trim();
  const botId = env.OMB_BOT_ID?.trim();
  if (!token || !botId) throw new UsageError("OMB_COMMS_TOKEN and OMB_BOT_ID must be set. Run this from a bot's turn in OpenMausBot.");
  return { base, token, botId, threadId: env.OMB_THREAD_ID?.trim() ?? "" };
}

async function call(turn, path, { method = "GET", body, timeoutMs }) {
  let response;
  try {
    response = await fetch(`${turn.base}${path}`, {
      method,
      headers: { authorization: `Bearer ${turn.token}`, "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    throw new Error(`Could not reach OpenMausBot at ${turn.base}: ${error instanceof Error ? error.message : String(error)}`);
  }
  const text = await response.text();
  let parsed;
  try { parsed = JSON.parse(text); } catch {}
  const json = parsed !== null && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  if (!response.ok) throw new Error(typeof json.error === "string" ? json.error : `OpenMausBot answered HTTP ${response.status}.`);
  return json;
}

async function teammates(turn) {
  const answer = await call(turn, `/api/internal/agents?self=${encodeURIComponent(turn.botId)}`, { timeoutMs: LIST_TIMEOUT_MS });
  return (Array.isArray(answer.bots) ? answer.bots : [])
    .filter((bot) => bot && typeof bot.id === "string" && typeof bot.name === "string" && bot.id !== turn.botId);
}

function teammateLine(bot) {
  const role = typeof bot.title === "string" && bot.title ? ` — ${bot.title}` : "";
  const state = typeof bot.statusText === "string" && bot.status !== "available" ? `, ${bot.statusText}` : bot.busy ? ", busy" : "";
  return `- ${bot.name}${role} [id: ${bot.id}${state}]`;
}

export function pickTeammate(bots, wanted) {
  const key = wanted.trim().replace(/^@/, "");
  const byId = bots.find((bot) => bot.id === key);
  if (byId) return byId;
  const named = bots.filter((bot) => bot.name.toLowerCase() === key.toLowerCase());
  if (named.length === 1) return named[0];
  if (named.length > 1) {
    throw new Error(`More than one teammate is named "${key}": ${named.map((bot) => bot.id).join(", ")}. Hand off by id.`);
  }
  throw new Error(`No teammate "${key}" is reachable. Run list-bots to see who is.`);
}

function parse(argv) {
  const flags = new Set(argv.filter((arg) => arg.startsWith("--")));
  const words = argv.filter((arg) => !arg.startsWith("--"));
  const known = new Set(["--help", "--json", "--consult", "--new-thread"]);
  const unknown = [...flags].find((flag) => !known.has(flag));
  if (unknown) throw new UsageError(`Unknown option ${unknown}.`);
  return { flags, command: words[0], rest: words.slice(1) };
}

export async function run(argv, env, out = (line) => console.log(line)) {
  const { flags, command, rest } = parse(argv);
  if (flags.has("--help") || command === "help" || command === undefined) {
    out(USAGE);
    return;
  }
  if (command === "list-bots") {
    const turn = turnEnv(env);
    const bots = await teammates(turn);
    if (flags.has("--json")) {
      out(JSON.stringify(bots.map((bot) => ({ id: bot.id, name: bot.name, role: bot.title ?? null, busy: Boolean(bot.busy) })), null, 2));
    } else {
      out(bots.length ? `Teammates you can reach:\n${bots.map(teammateLine).join("\n")}` : "No teammates you can reach.");
    }
    return;
  }
  if (command === "handoff") {
    const [wanted, ...words] = rest;
    const message = words.join(" ").trim();
    if (!wanted || !message) throw new UsageError("handoff needs a teammate's name or id and a message.");
    const turn = turnEnv(env);
    const target = pickTeammate(await teammates(turn), wanted);
    const receipt = await call(turn, "/api/internal/coordinate-bots", {
      method: "POST",
      timeoutMs: HANDOFF_TIMEOUT_MS,
      body: {
        botIds: [target.id], message,
        ...(flags.has("--consult") ? { consult: true } : {}),
        ...(flags.has("--new-thread") ? { thread: "new" } : {}),
      },
    });
    out(`Handed off to ${target.name} [id: ${target.id}]. Their answer resumes you: end your turn now.\n${JSON.stringify(receipt)}`);
    return;
  }
  throw new UsageError(`Unknown command "${command}".`);
}

function invokedDirectly() {
  try { return realpathSync(process.argv[1] ?? "") === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; }
}

if (invokedDirectly()) {
  run(process.argv.slice(2), process.env).catch((error) => {
    console.error(`omb-handoff: ${error instanceof Error ? error.message : String(error)}`);
    if (error instanceof UsageError) console.error('Run node "$OMB_HANDOFF_BIN" --help for usage.');
    process.exitCode = error instanceof UsageError ? 2 : 1;
  });
}
