// GitHub Copilot CLI over ACP (`copilot --acp --stdio`), billed to the signed-in Copilot plan.
// Copilot CLI 1.0.103 advertises its models as the `model` config option, each with `_meta.copilotUsage`
// (the premium-request multiplier), and per-model effort as `reasoning_effort`; session/set_config_option
// validates and confirms both. CLI 1.0.105 leaves that option's currentValue unset once the session is on
// Auto (the stored id stays `auto`; the picker may show Copilot Fusion and an autoTier instead). Its own
// `allow_all` option stays at its `off` default: the ACP broker answers every permission request.
import { createHash } from "node:crypto";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import type { DriverCreateInput, ModelCatalog, ProviderAdapter, ProviderErrorCode, ProviderInstance, RuntimeEventListener } from "../../contracts.ts";
import { createAcpDriver, type AccountErrorCode, type AcpConfig, type AcpSupport } from "./core.ts";
import { COPILOT_CATALOG_HOME, COPILOT_DEFAULT_BOT, copilotBotHomePath, copilotHome, copilotHomeLinks, prepareCopilotHome } from "./copilot-home.ts";
import { AcpDiscoveryRpcError, discoverAcpModels, DISCOVERY_CLIENT_NAME, type AcpDiscoveryOptions } from "./custom-model-catalog.ts";
import { offeredModels } from "./config-options.ts";
import { mcpBannerFilter } from "./mcp-banner.ts";
import { writeFileAtomicIfChanged } from "../../atomic.ts";
import { HANDOFF_CLI } from "../../proxy-paths.ts";

const AUTO = "auto";
const MODELS: ModelCatalog = { default: AUTO, options: [{ id: AUTO, label: "Auto" }] };
const SPAWN_ARGS = ["--acp", "--stdio"];
const SIGN_IN = "copilot login";
const LOGIN_NOTE = `GitHub Copilot is not signed in. Run ${SIGN_IN} in a terminal, then check again.`;
/** Precedence order Copilot CLI reads its token from (`copilot login --help`, 1.0.103); each beats the stored login. */
const TOKEN_ENV = ["COPILOT_GITHUB_TOKEN", "GH_TOKEN", "GITHUB_TOKEN"] as const;
const SIGNED_IN_FOR_MS = 5 * 60_000;
const SIGNED_OUT_FOR_MS = 60_000;
/** A probe that failed without the agent's word on the login (timeout, crash, wrong binary) proves nothing. */
const UNPROVEN_FOR_MS = 15_000;
/** A `copilot` on PATH that never speaks ACP (VS Code's shim) would otherwise block the sign-in check for the
 * probe's request timeouts. */
const SIGN_IN_WAIT_MS = 3_000;

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown> : undefined;
}

/** "Claude Haiku 4.5 · 0.33x": the multiplier is what a prompt costs in premium requests. */
export function copilotModelLabel(model: { id: string; label: string }, sessionNew: unknown): string {
  const configOptions = record(sessionNew)?.configOptions;
  const option = Array.isArray(configOptions)
    ? configOptions.map(record).find((entry) => entry?.type === "select" && (entry.id === "model" || entry.category === "model"))
    : undefined;
  const values = Array.isArray(option?.options) ? option.options.map(record) : [];
  const usage = record(values.find((value) => value?.value === model.id)?._meta)?.copilotUsage;
  return typeof usage === "string" && /^\d+(?:\.\d+)?x$/.test(usage) ? `${model.label} · ${usage}` : model.label;
}

export { copilotBotHomePath, copilotHome, removeCopilotBotHome } from "./copilot-home.ts";

/** A workspace.yaml scalar: plain as Copilot CLI 1.0.105 writes it, or quoted. */
function yamlScalar(value: string): string {
  const quoted = /^(["'])(.*)\1$/.exec(value);
  if (!quoted) return value;
  return quoted[1] === "'" ? quoted[2].replaceAll("''", "'") : quoted[2].replace(/\\(["\\])/g, "$1");
}

/** The CLI may record the cwd resolved (a symlinked temp dir, a long name for an 8.3 one) or, on Windows, in
 * another case; both sides are compared in every form they resolve to. */
async function sameFolder(recorded: string, cwd: string): Promise<boolean> {
  const forms = async (path: string) => {
    const all = [resolve(path)];
    try { all.push(await realpath(path)); } catch {}
    return all.map((form) => (process.platform === "win32" ? form.toLowerCase() : form));
  };
  const ours = new Set(await forms(cwd));
  return (await forms(recorded)).some((form) => ours.has(form));
}

/** Copilot CLI 1.0.103 keeps every ACP session, even an empty one closed with session/close, under
 * `<COPILOT_HOME>/session-state/<id>`, where it would sit in the person's `copilot --resume` list. Only a
 * folder whose workspace.yaml names this discovery's own temporary cwd and client is removed. */
export async function forgetCopilotDiscoverySession({ sessionId, cwd, env }: { sessionId: string; cwd: string; env: Record<string, string | undefined> }): Promise<void> {
  if (!/^[\w-]{1,128}$/.test(sessionId)) return;
  const folder = join(copilotHome(env), "session-state", sessionId);
  let workspace: string;
  try { workspace = await readFile(join(folder, "workspace.yaml"), "utf8"); } catch { return; }
  const field = (name: string) => {
    const value = new RegExp(`^${name}:[ \\t]*(.*?)[ \\t]*$`, "m").exec(workspace)?.[1];
    return value === undefined ? undefined : yamlScalar(value);
  };
  const recorded = field("cwd");
  if (!recorded || field("client_name") !== DISCOVERY_CLIENT_NAME || !(await sameFolder(recorded, cwd))) return;
  await rm(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}

// Copilot CLI gets to exit on its own, releasing its session folder, before forgetSession removes that folder.
const DISCOVERY: AcpDiscoveryOptions = {
  default: AUTO, label: copilotModelLabel, exitGraceMs: 2_000, forgetSession: forgetCopilotDiscoverySession,
};

/** The home holds the CLI's stored login, GH_HOST picks the GitHub it signs in to, and a token in the
 * environment outranks both; only its digest is kept. */
const signInKey = (env: Record<string, string | undefined>, cli: string) => {
  const tokens = createHash("sha256").update(TOKEN_ENV.map((name) => env[name]?.trim() ?? "").join("\0")).digest("hex");
  return [cli, copilotHome(env), env.GH_HOST ?? "", tokens].join("\0");
};
const signIns = new Map<string, { signedIn: Promise<boolean>; until: number }>();
const lastSignIns = new Map<string, boolean>();

interface SignInAnswer { signedIn: boolean; forMs: number }

/** Shares one probe between concurrent callers, then keeps its answer for as long as it holds. */
function rememberSignIn(key: string, answer: Promise<SignInAnswer>): Promise<boolean> {
  const signedIn = answer.then((value) => value.signedIn);
  signIns.set(key, { signedIn, until: Number.POSITIVE_INFINITY });
  void answer.then(({ signedIn: value, forMs }) => {
    lastSignIns.set(key, value);
    if (signIns.get(key)?.signedIn === signedIn) signIns.set(key, { signedIn, until: Date.now() + forMs });
  });
  return signedIn;
}

/** Only the refusal a turn would also report as a missing login proves one. Any other failure leaves the
 * engine offered, so the turn reports the real error, but is asked again soon. */
const signedInAfter = (discovery: Promise<unknown>): Promise<SignInAnswer> => discovery.then(
  () => ({ signedIn: true, forMs: SIGNED_IN_FOR_MS }),
  (error) => error instanceof AcpDiscoveryRpcError
    && classifyCopilotError({ code: error.code, message: error.rpcMessage }) === "invalid_credentials"
    ? { signedIn: false, forMs: SIGNED_OUT_FOR_MS }
    : { signedIn: true, forMs: UNPROVEN_FOR_MS });

/** A refresh also answers the sign-in question, so the snapshot after it starts nothing. */
export function resolveCopilotModels(env: Record<string, string | undefined>, config: Pick<AcpConfig, "cli">): Promise<ModelCatalog> {
  const catalog = discoverAcpModels(env, config.cli, SPAWN_ARGS, DISCOVERY);
  void rememberSignIn(signInKey(env, config.cli), signedInAfter(catalog));
  return catalog;
}

/** The login sits in the OS credential store or in a token, either of which may have expired, and only the
 * CLI checks them, so an empty session/new (no prompt, no premium request) answers. */
export function copilotSignedIn(
  env: Record<string, string | undefined>, config: Pick<AcpConfig, "cli">, waitMs = SIGN_IN_WAIT_MS,
): Promise<boolean> {
  const key = signInKey(env, config.cli);
  const cached = signIns.get(key);
  const probe = cached && cached.until > Date.now() ? cached.signedIn
    : rememberSignIn(key, signedInAfter(discoverAcpModels(env, config.cli, SPAWN_ARGS, { ...DISCOVERY, variants: false })));
  return new Promise((done) => {
    const timer = setTimeout(() => done(lastSignIns.get(key) ?? true), waitMs);
    void probe.then((signedIn) => { clearTimeout(timer); done(signedIn); });
  });
}

const QUALIFIER = "(?:github |copilot |oauth |access )";
/** Whole login phrases: a bare "token" or "auth" would also match "max tokens exceeded" or "author". A missing
 * credential needs the GitHub/Copilot qualifier, as an MCP server's own key can be missing too. */
const LOGIN_REFUSAL = new RegExp([
  String.raw`auth(?:entication|orization)? (?:is )?required`,
  "unauthenticated",
  "unauthorized",
  "authentication failed",
  String.raw`not (?:logged|signed) ?in`,
  String.raw`(?:log|sign) ?in (?:is )?required`,
  String.raw`(?:run|use) .?copilot login`,
  String.raw`(?:invalid|expired|revoked) ${QUALIFIER}?(?:token|credentials?)`,
  String.raw`(?:no|missing) ${QUALIFIER}(?:token|credentials?)`,
  String.raw`(?:token|credentials?) (?:has |have )?expired`,
  String.raw`(?:token|credentials?) (?:is |are )?(?:invalid|revoked)`,
  "bad credentials",
].map((phrase) => String.raw`\b${phrase}\b`).join("|"));
/** A refusal about an MCP server's credentials is that server's, not the Copilot login's. */
const MCP_SERVER = /\bmcp\b/;

/** -32000 is ACP's `auth_required`, but some agents reuse it for other failures; the text must agree. */
export function classifyCopilotError(error: unknown): ProviderErrorCode | undefined {
  const value = record(error);
  const text = `${typeof value?.message === "string" ? value.message : ""}`.toLowerCase();
  return value?.code === -32000 && LOGIN_REFUSAL.test(text) && !MCP_SERVER.test(text) ? "invalid_credentials" : undefined;
}

export function describeCopilotAccountError(code: AccountErrorCode): string {
  return code === "invalid_credentials" ? LOGIN_NOTE
    : "GitHub Copilot refused this request for the signed-in account. Check its Copilot plan and premium request allowance, then try again.";
}

/** Names compare case-insensitively because Windows environments do. */
function deleteEnv(env: Record<string, string | undefined>, name: string): void {
  for (const key of Object.keys(env)) if (key.toUpperCase() === name) delete env[key];
}

// Copilot refuses every function in the reserved `browser` and `computer` namespaces with an HTTP 400 on each turn,
// and names an MCP server's namespace after its config key: only those two keys get a prefix, so other servers keep theirs.
const COPILOT_RESERVED_SERVER_NAMES: ReadonlySet<string> = new Set(["browser", "computer"]);

/** The config key Copilot gets for each server, in order: a reserved name becomes `maus_<name>` (numbered if taken). */
export function copilotServerNames(names: readonly string[]): string[] {
  const taken = new Set(names);
  return names.map((name) => {
    if (!COPILOT_RESERVED_SERVER_NAMES.has(name.toLowerCase())) return name;
    let key = `maus_${name}`;
    for (let n = 2; taken.has(key); n++) key = `maus_${name}_${n}`;
    taken.add(key);
    return key;
  });
}

/** Opt-in for OpenMausBot's own MCP servers (agents, browser, data...) in Copilot turns. */
export const COPILOT_CUSTOM_MCP_ENV = "OMB_COPILOT_CUSTOM_MCP";
const optedIn = (value: string | undefined) => /^(?:1|true|yes|on)$/i.test(value?.trim() ?? "");

/** What `scripts/omb-handoff.mjs` reads from the shell Copilot CLI runs it in. */
export function handoffEnv(handoff: { url: string; token: string }, botId: string | undefined, threadId: string): Record<string, string> {
  return {
    OMB_HARNESS_URL: handoff.url, OMB_COMMS_TOKEN: handoff.token, OMB_BOT_ID: botId ?? "", OMB_THREAD_ID: threadId,
    OMB_HANDOFF_BIN: HANDOFF_CLI,
  };
}

interface CopilotSupportOptions {
  /** The bot whose COPILOT_HOME the CLI runs in. */
  botKey: string;
  /** The folder of the launcher MCP configs; null mounts no MCP server of OpenMausBot's own. */
  mcpDirectory: string | null;
  /** The catalog this instance takes instead of starting a discovery of its own. */
  sharedModels?: () => ModelCatalog;
}

function copilotSupport({ botKey, mcpDirectory, sharedModels }: CopilotSupportOptions): AcpSupport {
  return {
    driverKind: "copilotAgent",
    displayName: "GitHub Copilot",
    models: MODELS,
    defaultCli: "copilot",
    nativeSource: "copilot.acp",
    images: true,
    loginNote: LOGIN_NOTE,
    install: {
      command: { darwin: "npm install -g @github/copilot", linux: "npm install -g @github/copilot", win32: "npm install -g @github/copilot" },
      needsNode: true,
      docsUrl: "https://docs.github.com/en/copilot/reference/acp-server",
      signInCommand: SIGN_IN,
    },
    spawnArgs: () => SPAWN_ARGS,
    transformEnv(env, _config, _instanceId, instanceEnvironment) {
      // COPILOT_ALLOW_ALL would approve every tool without asking the broker.
      deleteEnv(env, "COPILOT_ALLOW_ALL");
      deleteEnv(env, COPILOT_CUSTOM_MCP_ENV);
      // A general GitHub token on the server would outrank the Copilot login; only one set on this engine counts.
      const own = new Set(Object.keys(instanceEnvironment).map((key) => key.toUpperCase()));
      for (const name of ["GH_TOKEN", "GITHUB_TOKEN"]) if (!own.has(name)) deleteEnv(env, name);
      if (own.has("COPILOT_HOME")) return;
      const host = copilotHome(env);
      deleteEnv(env, "COPILOT_HOME");
      env.COPILOT_HOME = prepareCopilotHome(copilotBotHomePath(botKey), host);
    },
    resolveModels: sharedModels ? () => sharedModels() : (env, config) => resolveCopilotModels(env, config),
    // Every fleet has this instance, and any `copilot` on PATH (VS Code's shim included) would otherwise be started
    // at launch: the catalog comes from the startup cache and refreshes when the engine is picked.
    resolveModelsOnCreate: false,
    selectModel: { configId: "model", unsetIds: [AUTO] },
    modelVariants: true,
    fallbackModel: (sessionConfig, catalogDefault) => {
      const offered = offeredModels(sessionConfig, "model");
      if (offered.includes(catalogDefault)) return catalogDefault;
      return offered.includes(AUTO) ? AUTO : null;
    },
    restartOnMcpChange: true,
    mcpServersFromLaunch: true,
    pickAuthMethod: () => null,
    authFailure: "continue",
    isAuthenticated: (env, config) => copilotSignedIn(env, config),
    classifyError: classifyCopilotError,
    describeAccountError: describeCopilotAccountError,
    accountErrorText: code => code === "invalid_credentials" ? undefined : { key: "chat.notice.copilotAccountRefused" },
    buildPromptText: (turn) => (turn.system ? `${turn.system}\n\n${turn.text}` : turn.text),
    leadingText: () => mcpBannerFilter((line) => console.warn(`copilot: dropped an MCP warning from the reply: ${line}`)),
    applyTurnEnv(env, { botId, threadId, mcpServers, shellHandoff }) {
      if (shellHandoff) Object.assign(env, handoffEnv(shellHandoff, botId, threadId));
      if (!mcpDirectory) return;
      const path = join(mcpDirectory, `${createHash("sha256").update(`${botId ?? ""}\0${threadId}`).digest("hex")}.json`);
      const names = copilotServerNames(mcpServers.map((server) => server.name));
      const servers = Object.fromEntries(mcpServers.map((server, index) => [names[index], "command" in server
        ? { type: "local", command: server.command, args: server.args,
          env: Object.fromEntries(server.env.map(({ name, value }) => [name, value])), tools: ["*"] }
        : { type: server.type, url: server.url,
          headers: Object.fromEntries(server.headers.map(({ name, value }) => [name, value])), tools: ["*"] }]));
      writeFileAtomicIfChanged(path, JSON.stringify({ mcpServers: servers }), { mode: 0o600, durable: false });
      env.OMB_COPILOT_MCP_CONFIG = path;
    },
    resolveCommand(env, config) {
      const home = env.COPILOT_HOME;
      const rw = home ? [home, ...copilotHomeLinks(home)] : [];
      if (!mcpDirectory) return Promise.resolve({ command: config.cli, rw });
      const path = env.OMB_COPILOT_MCP_CONFIG;
      if (!path) throw new Error("GitHub Copilot's tool configuration was not prepared.");
      // Copilot CLI 1.0.105 rejects stdio servers from ACP clients; --additional-mcp-config accepts them from its launcher.
      return Promise.resolve({ command: config.cli, args: ["--additional-mcp-config", `@${path}`], rw });
    },
  };
}

/** Without the opt-in no MCP server of OpenMausBot's own is mounted, so no bot is told about its tools. */
const WITHOUT_OWN_MCP: Partial<ProviderAdapter["capabilities"]> = {
  agentsMcp: false, customMcp: false, computerMcp: false, composioMcp: false, browserMcp: false,
  emailMcp: false, deviceMcp: false, phoneMcp: false, localComputerMcp: false,
};

const SHUTTING_DOWN = "GitHub Copilot is shutting down";

/** One Copilot CLI per bot, each in its own COPILOT_HOME: bots taking turns in a room keep their warm processes and
 * never share a session. Model discovery, the sign-in probe and memory upkeep run in the catalog home, and every bot
 * takes the catalog it read. */
async function createCopilotInstance(input: DriverCreateInput<AcpConfig>): Promise<ProviderInstance> {
  // Copilot Business and Enterprise org policies that allowlist MCP servers refuse a session whose launcher adds others.
  const ownMcp = optedIn(input.environment[COPILOT_CUSTOM_MCP_ENV] ?? process.env[COPILOT_CUSTOM_MCP_ENV]);
  const mcpDirectory = ownMcp ? await mkdtemp(join(tmpdir(), "omb-copilot-mcp-")) : null;
  const cleanup = async () => {
    if (mcpDirectory) await rm(mcpDirectory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  };
  const listeners = new Set<RuntimeEventListener>();
  const bots = new Map<string, ProviderInstance>();
  const starting = new Map<string, Promise<ProviderInstance>>();
  const threadBots = new Map<string, string>();
  let disposed = false;

  const start = async (botKey: string, sharedModels?: () => ModelCatalog) => {
    const inner = await createAcpDriver(copilotSupport({ botKey, mcpDirectory, sharedModels })).create(input);
    inner.adapter.onEvent((event) => { for (const listener of listeners) listener(event); });
    return inner;
  };
  let catalog: ProviderInstance;
  try {
    catalog = await start(COPILOT_CATALOG_HOME);
  } catch (error) {
    await cleanup();
    throw error;
  }

  const botInstance = (botKey: string): Promise<ProviderInstance> => {
    const ready = bots.get(botKey);
    if (ready) return Promise.resolve(ready);
    const pending = starting.get(botKey) ?? start(botKey, () => catalog.models).then(async (inner) => {
      if (disposed) {
        await inner.dispose();
        throw new Error(SHUTTING_DOWN);
      }
      await inner.refreshModels?.();
      bots.set(botKey, inner);
      return inner;
    }).finally(() => starting.delete(botKey));
    starting.set(botKey, pending);
    return pending;
  };
  const inners = () => [catalog, ...bots.values()];
  /** The thread's last bot first, then any other bot with a turn running on it. */
  const owners = (threadId: string): ProviderInstance[] => {
    const last = bots.get(threadBots.get(threadId) ?? "");
    return [...new Set([...(last ? [last] : []), ...inners().filter((inner) => inner.adapter.hasSession(threadId))])];
  };

  const adapter: ProviderAdapter = {
    provider: catalog.adapter.provider,
    capabilities: ownMcp ? catalog.adapter.capabilities : { ...catalog.adapter.capabilities, ...WITHOUT_OWN_MCP, shellHandoff: true },
    sendTurn: async (turn) => {
      if (disposed) throw new Error(SHUTTING_DOWN);
      const botKey = turn.botId ?? COPILOT_DEFAULT_BOT;
      const inner = await botInstance(botKey);
      threadBots.set(turn.threadId, botKey);
      return inner.adapter.sendTurn(turn);
    },
    interruptTurn: async (threadId, turnId) => {
      const targets = owners(threadId);
      await Promise.all((turnId === undefined ? targets.slice(0, 1) : targets).map((inner) => inner.adapter.interruptTurn(threadId, turnId)));
    },
    respondToRequest: async (threadId, requestId, decision) => {
      for (const inner of owners(threadId)) {
        const outcome = await inner.adapter.respondToRequest(threadId, requestId, decision);
        if (outcome !== "unavailable") return outcome;
      }
      return "unavailable";
    },
    ...(catalog.adapter.steer ? {
      steer: (threadId: string, text: string, images?: Parameters<NonNullable<ProviderAdapter["steer"]>>[2]) =>
        owners(threadId)[0]?.adapter.steer?.(threadId, text, images) ?? Promise.resolve("refused" as const),
    } : {}),
    hasSession: (threadId) => inners().some((inner) => inner.adapter.hasSession(threadId)),
    enginePid: (threadId) => owners(threadId).map((inner) => inner.adapter.enginePid?.(threadId)).find((pid) => pid !== undefined),
    stopAll: async () => {
      await Promise.all(inners().map((inner) => inner.adapter.stopAll()));
    },
    onEvent: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };

  const instance = Object.defineProperties({}, Object.getOwnPropertyDescriptors(catalog)) as ProviderInstance;
  return Object.assign(instance, {
    adapter,
    ...(catalog.refreshModels ? {
      refreshModels: async () => {
        await catalog.refreshModels!();
        await Promise.all([...bots.values()].map((inner) => inner.refreshModels?.()));
      },
    } : {}),
    botProcess: (botId: string) => {
      const pid = bots.get(botId)?.enginePids?.()[0];
      return { running: pid !== undefined, pid: pid ?? null };
    },
    forgetBot: async (botId: string) => {
      if (botId === COPILOT_CATALOG_HOME) return;
      const pending = starting.get(botId);
      if (pending) await pending.catch(() => undefined);
      const inner = bots.get(botId);
      bots.delete(botId);
      for (const [threadId, owner] of threadBots) if (owner === botId) threadBots.delete(threadId);
      await inner?.dispose();
    },
    dispose: async () => {
      disposed = true;
      try {
        await Promise.allSettled(starting.values());
        const results = await Promise.allSettled(inners().map((inner) => inner.dispose()));
        bots.clear();
        threadBots.clear();
        listeners.clear();
        const failed = results.find((result) => result.status === "rejected");
        if (failed) throw failed.reason;
      } finally {
        await cleanup();
      }
    },
  });
}

const BASE_DRIVER = createAcpDriver(copilotSupport({ botKey: COPILOT_CATALOG_HOME, mcpDirectory: null }));

export const CopilotAgentDriver = {
  ...BASE_DRIVER,
  create: createCopilotInstance,
};
