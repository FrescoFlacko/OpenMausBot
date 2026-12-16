import { userError, userErrorFields } from "../user-errors.ts";
import { signInReasonOf } from "../../shared/sign-in-outcome.ts";
import { modelManifest } from "../model-manifest/manifest.ts";
import { z } from "zod";
import { providerIconError } from "../../shared/provider-icon.ts";
import { busyProviderSelections as busySelections } from "../busy-providers.ts";
import { persistableInstanceConfigs, saveConfig, withInstanceCli, type AppConfig } from "../config.ts";
import type { InstanceConfigMap, ModelSelection, ProviderInstance } from "../contracts.ts";
import { BUILT_IN_DRIVERS } from "../drivers/builtIn.ts";
import { findCliCandidates, resetPathCache } from "../env-path.ts";
import type { ProviderRegistry } from "../harness/registry.ts";
import { productName } from "../brand.ts";
import { checkEngine, type EngineCheck } from "../engine-check.ts";
import { cliBoxMountRoots } from "../cli-probe.ts";
import { botBox } from "../bot-box/box.ts";
import { HOSTED_PROVIDER_SETTINGS_ERROR } from "../hosted-models.ts";
import { completeFromBody, type ProviderAuthSessions } from "../provider-auth-sessions.ts";
import { providerIconPatchSchema, withInstanceIcon } from "../provider-icon.ts";
import { fromPairedDevice, isLoopbackHost, isProxied } from "../request-auth.ts";
import type { SessionRegistry } from "../sessions.ts";
import type { Store } from "../store.ts";
import type { BusyFlag, ConfigStatus } from "./config.ts";
import { PASS, type RouteHandler } from "./table.ts";

const instanceSettingsSchema = z.object({
  cli: z.string().max(4096).refine((value) => !/\p{Cc}/u.test(value), "CLI cannot contain control characters").optional(),
  hidden: z.boolean().optional(),
}).strict().refine((value) => Object.keys(value).length > 0, "No settings supplied");

export interface InstanceRouteDeps {
  store: Pick<Store, "bots" | "tasks">;
  cfg: AppConfig;
  registry: Pick<ProviderRegistry, "get" | "refreshModels" | "installRuntime" | "cliTarget" | "forgetSnapshots" | "onWrongCli">;
  sessions: Pick<SessionRegistry, "isLive">;
  providerAuthSessions: Pick<ProviderAuthSessions, "status" | "start" | "revokeOwner" | "signOut" | "complete" | "cancel">;
  hostedModels: boolean;
  providerConfigBusy: BusyFlag;
  providerInstancesChanging: Pick<Set<string>, "add" | "delete">;
  describeInstances(): Promise<unknown>;
  persistProviderInstance(instanceId: string, instances: InstanceConfigMap): Promise<void>;
  configStatus(): ConfigStatus;
  broadcast(payload: Record<string, unknown>): void;
  testCliBinary(cli: string, driver: (typeof BUILT_IN_DRIVERS)[number] | undefined): Promise<unknown>;
  cliProbeEnvironment(): NodeJS.ProcessEnv;
  threadBusy(botId: string, threadId: string): boolean;
  botForThread(botId: string, threadId: string): Pick<{ modelSelection: ModelSelection }, "modelSelection"> | null;
  activeGroupTurnForBot(botId: string): { threadId: string } | null;
  /** The server's tested-AI record (server/tested-ai.ts): a check there also settles the new-bot default. */
  checkInstance?(instance: ProviderInstance): Promise<EngineCheck>;
  /** The bots' sandbox is required here and did not start, so no engine can start a bot (bot-box/box.ts); replaced in tests. */
  boxRefusing?(): boolean;
  /** The tool folders a custom CLI inside the data folder must sit under for a boxed turn to see it, or null when the
   * path is not one the sandbox hides (cli-probe.ts); replaced in tests. */
  cliBoxMountRoots?(cli: string): readonly string[] | null;
}

/** The engines as a member (a client-scope session) sees them: names, models and capabilities, never the signed-in
 * account, CLI paths, sign-in commands or a server's address. */
function memberInstances(described: unknown): unknown[] {
  return (Array.isArray(described) ? described as Array<Record<string, any>> : []).map((instance) => ({
    instanceId: instance.instanceId, driverKind: instance.driverKind, displayName: instance.displayName, readOnly: true,
    ...(instance.icon ? { icon: instance.icon } : {}), ...(instance.access ? { access: instance.access } : {}),
    models: instance.models, ...(instance.capabilities ? { capabilities: instance.capabilities } : {}),
    snapshot: { state: instance.snapshot?.state, ...(typeof instance.snapshot?.authenticated === "boolean" ? { authenticated: instance.snapshot.authenticated } : {}) },
  }));
}

/** What a paired device is told when it sends what only the computer sets. None starts "forbidden: a paired device may"
 * or "no route:", which a phone reads as "update your computer". */
const PAIRED_DEVICE_REFUSAL = {
  settings: "Set on the computer: an engine's command path. From your phone you can hide or show it.",
} as const;

export function createInstanceRoutes(deps: InstanceRouteDeps): RouteHandler {
  const {
    store, cfg, registry, sessions, providerAuthSessions, hostedModels, providerConfigBusy, providerInstancesChanging,
    persistProviderInstance, configStatus, broadcast, testCliBinary, threadBusy,
    botForThread, activeGroupTurnForBot,
  } = deps;
  const describeInstances = () => deps.describeInstances();
  /** Bots, their backups and threads, the new-bot default, or a turn running on it: a provider in use can't go away. */
  const providerInUse = (instanceId: string): boolean => cfg.defaultModelSelection?.instanceId === instanceId || store.bots.some((bot) =>
    bot.modelSelection.instanceId === instanceId || bot.fallback?.some(candidate => candidate.instanceId === instanceId) || store.tasks(bot.id).some((task) => task.modelSelection?.instanceId === instanceId)) ||
    busyProviderSelections().some((selection) => selection.instanceId === instanceId);
  /** Why providerInUse refuses. A conversation keeps its own model after its bot's changes: name those, since Settings
   * counts only the bots. */
  const inUseRefusal = (instanceId: string, action: "removing" | "hiding"): string => {
    const threads = store.bots.flatMap((bot) => store.tasks(bot.id)
      .filter((task) => task.modelSelection?.instanceId === instanceId).map((task) => `"${task.title}" (${bot.name})`));
    const byBots = cfg.defaultModelSelection?.instanceId === instanceId || store.bots.some((bot) =>
      bot.modelSelection.instanceId === instanceId || bot.fallback?.some((candidate) => candidate.instanceId === instanceId));
    if (byBots || !threads.length) {
      return action === "removing"
        ? "Choose another account for the bots and default model using this account before removing it."
        : "Choose another model for the bots and default model using this provider before hiding it.";
    }
    const more = threads.length > 5 ? ` and ${threads.length - 5} more` : "";
    return `These conversations are set to this ${action === "removing" ? "account" : "provider"}: ${threads.slice(0, 5).join(", ")}${more}. Pick another model in them first, then try ${action} it again.`;
  };
  const busyProviderSelections = () => busySelections({ store, threadBusy, botForThread, activeGroupTurnForBot }).map(({ selection }) => selection);
  /** After the app installed its own copy of an engine whose CLI found a copy that does not start: point the engine at the
   * app's copy, as Set CLI would. Not while provider settings are changing or a bot is using the engine. */
  const useAppCopy = async (instanceId: string, cli: string): Promise<boolean> => {
    if (providerConfigBusy.get() || busyProviderSelections().some((selection) => selection.instanceId === instanceId)) return false;
    providerConfigBusy.set(true);
    providerInstancesChanging.add(instanceId);
    try {
      const result = withInstanceCli(cfg, instanceId, cli);
      const instances = persistableInstanceConfigs(result.config);
      if (!result.ok || !Object.hasOwn(instances, instanceId)) return false;
      await persistProviderInstance(instanceId, instances);
      return true;
    } finally {
      providerInstancesChanging.delete(instanceId);
      providerConfigBusy.set(false);
    }
  };
  // A saved CLI path that runs another program (an install command pasted as the path) gives way to the engine's own CLI
  // once one is installed, by itself: nobody has to find Reset.
  registry?.onWrongCli?.((instanceId, cli) => useAppCopy(instanceId, cli));
  return async (ctx) => {
    const { req, res, url, path, method, auth, json, readBody } = ctx;
    if (method === "GET" && path === "/api/instances/hidden") {
      const hidden = Object.entries(persistableInstanceConfigs(cfg)).filter(([, entry]) => entry.hidden === true);
      return json(res, 200, { instances: hidden.map(([instanceId, entry]) => ({ instanceId, driverKind: entry.driver, displayName: entry.displayName ?? BUILT_IN_DRIVERS.find((driver) => driver.driverKind === entry.driver)?.metadata.displayName ?? instanceId })) });
    }
    if (method === "GET" && path === "/api/instances") {
      // A member reads what picking a model and steering a turn need; a rescan and a fresh read stay the admin's.
      if (auth.kind === "session" && !auth.scopes.includes("admin")) return json(res, 200, { instances: memberInstances(await describeInstances()) });
      // Rescan PATH: Windows never pushes PATH changes into a live process, so a CLI installed since launch stays invisible.
      resetPathCache();
      if (url.searchParams.get("fresh") === "1") registry.forgetSnapshots();
      // Whatever this download brings shows on the next open; the answer does not wait for it.
      void modelManifest().refreshOnDemand().catch(() => {});
      return json(res, 200, { instances: await describeInstances() });
    }
    // How many engines could start a bot now, never which: the check an update makes that the new version still can
    // (deploy/update.sh), which a shared server lets a local caller without a session make (SERVICE_ALLOW).
    // Where the bots' sandbox is required and did not start, none can: an update that leads there is rolled back.
    if (method === "GET" && path === "/api/health/engines") {
      if ((deps.boxRefusing ?? (() => botBox.refusing()))()) return json(res, 200, { app: "openmausbot", engines: 0, sandbox: "refusing" });
      const described = await describeInstances();
      const available = Array.isArray(described) ? described.filter((instance) => Object(Object(instance).snapshot).state === "available").length : 0;
      return json(res, 200, { app: "openmausbot", engines: available });
    }
    const companyMutation = /^\/api\/instances\/(company\.[\w.-]+)(?:\/|$)/.exec(path);
    if (hostedModels && path.startsWith("/api/instances/") && method !== "GET") return json(res, 403, { error: HOSTED_PROVIDER_SETTINGS_ERROR });
    if (companyMutation && method !== "GET") return json(res, 403, { error: "Company accounts are read-only here. Manage this connection in desktop Settings." });

    const instanceIconPatch = /^\/api\/instances\/([\w.-]+)\/icon$/.exec(path);
    if (method === "PATCH" && instanceIconPatch) {
      if (!String(req.headers["content-type"] ?? "").toLowerCase().startsWith("application/json")) {
        return json(res, 415, { error: "content-type must be application/json" });
      }
      const parsed = providerIconPatchSchema.safeParse(await readBody(req, 192 * 1024));
      if (!parsed.success) {
        const detail = parsed.error.issues[0]?.message;
        return json(res, 400, { error: detail && detail !== "Invalid input" ? detail : "Choose a built-in icon or upload a PNG, JPEG, or WebP image up to 128 KB." });
      }
      if (parsed.data.icon) {
        const invalid = providerIconError(parsed.data.icon);
        if (invalid) return json(res, 400, { error: invalid });
      }
      if (providerConfigBusy.get()) return json(res, 409, { error: "provider settings are already being updated" });
      providerConfigBusy.set(true);
      try {
        const changed = withInstanceIcon(cfg, instanceIconPatch[1], parsed.data.icon);
        if (!changed.ok) return json(res, 404, { error: `unknown instance "${instanceIconPatch[1]}"` });
        saveConfig({ instances: changed.instances }, { replaceInstances: true });
        cfg.instances = changed.instances;
        broadcast({ kind: "config", ...configStatus() });
        return json(res, 200, { instances: await describeInstances() });
      } finally { providerConfigBusy.set(false); }
    }








    // Each phone has its own sign-in, so it never resumes or reads the computer's, or another phone's.
    const signInOwner = () => auth.kind === "session" ? auth.session.id
      : fromPairedDevice(req, auth) ? `companion:${String(req.headers["x-openmausbot-companion-device"] ?? "")}` : "loopback";
    const authStatus = /^\/api\/instances\/([\w.-]+)\/auth\/status$/.exec(path);
    if (method === "GET" && authStatus) {
      res.setHeader("cache-control", "no-store");
      const state = await providerAuthSessions.status(authStatus[1], signInOwner(), url.searchParams.get("flowId") ?? "");
      // A finished device sign-in changed what the engine reports; the page reads the engines next.
      if (state.phase !== "waiting") registry.forgetSnapshots();
      return json(res, 200, { auth: state });
    }
    const instanceAction = /^\/api\/instances\/([\w.-]+)\/(refresh-models|install|check|auth\/start|auth\/complete|auth\/cancel|auth\/sign-out)$/.exec(path);
    if (method === "POST" && instanceAction) {
      if (!String(req.headers["content-type"] ?? "").toLowerCase().startsWith("application/json")) {
        return json(res, 415, { error: "content-type must be application/json" });
      }
      const instanceId = instanceAction[1];
      const action = instanceAction[2];
      const owner = signInOwner();
      if (action.startsWith("auth/")) res.setHeader("cache-control", "no-store");
      try {
        if (action === "check") {
          const instance = registry.get(instanceId);
          if (!instance) return json(res, 404, { error: "unknown instance" });
          res.setHeader("cache-control", "no-store");
          // A check is the person asking again: what was last read of the sign-in does not stand in for it.
          instance.forgetAuthentication?.();
          registry.forgetSnapshots();
          return json(res, 200, await (deps.checkInstance ?? checkEngine)(instance));
        }
        if (action === "refresh-models") {
          if (!(await registry.refreshModels(instanceId))) return json(res, 404, { error: "unknown instance" });
          return json(res, 200, { instances: await describeInstances() });
        }
        if (action === "install") {
          const installed = await registry.installRuntime(instanceId);
          if (!installed) return json(res, 404, { error: "Installing this engine from Settings is not available on this server. Use the install command on the machine running OpenMausBot." });
          const usingAppCopy = installed !== true && await useAppCopy(instanceId, installed.useCli);
          return json(res, 200, { instances: await describeInstances(), ...(usingAppCopy ? { usingAppCopy: true } : {}) });
        }
        if (action === "auth/start") {
          const instance = registry.get(instanceId);
          if (!instance) return json(res, 404, { error: "unknown instance" });
          // The official local OAuth callback terminates on this machine, not a phone or a remote browser.
          if ((instance.authenticationMethod === "browser-pkce" || instance.authenticationMethod === "browser")
            && (isProxied(req) || !isLoopbackHost(req.socket.remoteAddress) || fromPairedDevice(req, auth))) {
            if (instance.authenticationMethod === "browser") {
              return json(res, 403, { error: `This sign-in happens in a browser on the computer running ${productName()}. Open ${productName()} there to sign in.` });
            }
            return json(res, 403, { error: `This sign-in finishes in a browser on the computer running ${productName()}. Open ${productName()} on that computer to sign in.` });
          }
          const started = await providerAuthSessions.start(instance, owner);
          if (started.phase === "succeeded") registry.forgetSnapshots();
          // Revocation can arrive while the CLI is obtaining a device code.
          if (auth.kind === "session" && !sessions.isLive(auth.session.id)) {
            providerAuthSessions.revokeOwner(owner);
            return json(res, 401, { error: "Your session ended. Start a new sign-in." });
          }
          return json(res, 200, { auth: started });
        }
        if (action === "auth/sign-out") {
          const instance = registry.get(instanceId);
          if (!instance) return json(res, 404, { error: "unknown instance" });
          await providerAuthSessions.signOut(instance, owner);
          registry.forgetSnapshots();
          return json(res, 200, { instances: await describeInstances() });
        }
        if (action === "auth/complete") {
          const handed = completeFromBody(providerAuthSessions, instanceId, owner, await readBody(req, 8192));
          if (!handed) return json(res, 400, { error: "flowId and a code or callbackUrl are required" });
          await handed;
          registry.forgetSnapshots();
          return json(res, 200, { ok: true });
        }
        const body = await readBody(req, 4096);
        await providerAuthSessions.cancel(instanceId, owner, typeof body?.flowId === "string" ? body.flowId : "");
        return json(res, 200, { ok: true });
      } catch (error) {
        const requestedStatus = error && typeof error === "object" ? (error as { status?: unknown }).status : undefined;
        const status = typeof requestedStatus === "number" && [400, 401, 404, 409, 413, 415].includes(requestedStatus) ? requestedStatus : 500;
        // `reason`: why a sign-in did not go on, as a fixed code (shared/sign-in-outcome.ts), such as `wrong_code` or `interrupted`.
        const reason = action.startsWith("auth/") ? signInReasonOf(error) : null;
        return json(res, status, { error: error instanceof Error ? error.message : String(error), ...userErrorFields(error), ...(reason ? { reason } : {}) });
      }
    }

    // ?name=claude → every `claude` on the augmented PATH, in PATH order (first = what a bare name runs).
    if (method === "GET" && path === "/api/cli-candidates") {
      const name = url.searchParams.get("name") ?? "";
      resetPathCache();
      return json(res, 200, { candidates: findCliCandidates(name) });
    }

    // POST {cli, driver} → spawn `<cli> --version` with the PATH a turn would use.
    if (method === "POST" && path === "/api/cli-test") {
      // JSON-only: this executes a local binary, so a hostile page must not send it as a simple cross-origin request.
      if (!String(req.headers["content-type"] ?? "").toLowerCase().startsWith("application/json")) {
        return json(res, 415, { error: "content-type must be application/json" });
      }
      const body = await readBody(req, 4096);
      const cli = typeof body?.cli === "string" ? body.cli.trim() : "";
      if (!cli || /[\n\r]/.test(cli)) return json(res, 400, { error: "cli must be a non-empty path" });
      const driver = typeof body?.driver === "string" ? BUILT_IN_DRIVERS.find((d) => d.driverKind === body.driver) : undefined;
      // testCliBinary uses a credential-redacted environment, so wrapper arguments cannot read inherited secrets.
      const probe = await testCliBinary(cli, driver);
      return json(res, 200, probe);
    }


    // PATCH /api/instances/:id {cli: "/path/to/cli" | ""}: "" reverts to the driver default. {hidden} hides or shows it.
    const instancePatch = /^\/api\/instances\/([\w.-]+)$/.exec(path);
    if (method === "PATCH" && instancePatch) {
      // JSON-only, so a hostile page cannot send it as a simple request.
      if (!String(req.headers["content-type"] ?? "").toLowerCase().startsWith("application/json")) {
        return json(res, 415, { error: "content-type must be application/json" });
      }
      const parsed = instanceSettingsSchema.safeParse(await readBody(req, 16384));
      if (!parsed.success) return json(res, 400, { ...userError("serverError.instance.settingsInvalid") });
      const body = parsed.data;
      if (fromPairedDevice(req, auth) && Object.keys(body).some((field) => field !== "hidden")) {
        return json(res, 403, { error: PAIRED_DEVICE_REFUSAL.settings });
      }
      const instanceId = instancePatch[1];
      const cli = typeof body.cli === "string" ? body.cli.trim() : "";
      const mountRoots = cli ? (deps.cliBoxMountRoots ?? cliBoxMountRoots)(cli) : null;
      if (mountRoots) return json(res, 400, { ...userError("serverError.instance.cliOutsideBoxMounts", { cli, roots: mountRoots.join(", ") }) });
      if (providerConfigBusy.get()) return json(res, 409, { error: "provider settings are already being updated" });
      if (busyProviderSelections().some((selection) => selection.instanceId === instanceId)) {
        return json(res, 409, { error: "Wait for bots using this account to finish before changing its settings." });
      }
      providerConfigBusy.set(true);
      providerInstancesChanging.add(instanceId);
      try {
        const result = body.cli === undefined ? { ok: true, config: cfg } : withInstanceCli(cfg, instanceId, body.cli);
        const instances = persistableInstanceConfigs(result.config);
        if (!result.ok || !Object.hasOwn(instances, instanceId)) return json(res, 404, { error: `unknown instance "${instanceId}"` });
        const entry = instances[instanceId];
        if (body.hidden === true && providerInUse(instanceId)) {
          return json(res, 409, { error: inUseRefusal(instanceId, "hiding") });
        }
        if (body.hidden !== undefined) {
          if (body.hidden) entry.hidden = true;
          else delete entry.hidden;
        }
        await persistProviderInstance(instanceId, instances);
        return json(res, 200, { instances: await describeInstances() });
      } finally {
        providerInstancesChanging.delete(instanceId);
        providerConfigBusy.set(false);
      }
    }

    if (method === "DELETE" && instancePatch) {
      const instanceId = instancePatch[1];
      if (providerConfigBusy.get()) return json(res, 409, { error: "provider settings are already being updated" });
      providerConfigBusy.set(true);
      providerInstancesChanging.add(instanceId);
      try {
        const instances = persistableInstanceConfigs(cfg);
        if (!Object.hasOwn(instances, instanceId)) return json(res, 404, { error: "unknown instance" });
        if (instances[instanceId].driver === "copilotAgent") return json(res, 400, { error: "Only added accounts can be removed here." });
        if (providerInUse(instanceId)) {
          return json(res, 409, { error: inUseRefusal(instanceId, "removing") });
        }
        delete instances[instanceId];
        await persistProviderInstance(instanceId, instances);
        return json(res, 200, { instances: await describeInstances() });
      } finally {
        providerInstancesChanging.delete(instanceId);
        providerConfigBusy.set(false);
      }
    }
    return PASS;
  };
}
