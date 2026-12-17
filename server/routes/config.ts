import { DISPLAY_NAME_MAX } from "../host/person-names.ts";
import { ABOUT_ME_MAX, normalizeAboutMe } from "../people-about.ts";
import { signInEnvRefusal } from "../sign-in-env.ts";
import { seatInviteRefusal } from "../license-seats.ts";
import {
  changedInstanceIds,
  engineLaunches,
  loadConfig,
  mergeOpenCodeProviderKeys,
  saveConfig,
  syncCredentialEnv,
  type AppConfig,
} from "../config.ts";
import type { InstanceConfigMap, ModelSelection } from "../contracts.ts";
import { type RequestAuth } from "../request-auth.ts";
import { parseConfigPatchForPerson } from "../decider/config-errors.ts";
import { DECIDER_KEY_ERROR, deciderIncludedHere, deciderPatchKey, deciderSavePatch, deciderBorrowedKey, type Decider } from "../decider/index.ts";
import type { ProviderRegistry } from "../harness/registry.ts";
import { forgetKey } from "../key-rejections.ts";
import { PROVIDER_KEY_KINDS } from "../provider-key-check.ts";
import type { SessionRegistry } from "../sessions.ts";
import { parseSkillMd } from "../skills.ts";
import type { Store } from "../store.ts";
import { refusalBody, userError } from "../user-errors.ts";
import type { ServerErrorBody } from "../../shared/server-text.ts";
import { patchMayChangeEngineStatus } from "./config-engine-effect.ts";
import { PASS, type RouteHandler } from "./table.ts";

export interface BusyFlag {
  get(): boolean;
  set(busy: boolean): void;
}

export type ModelSelectionCheck = { ok: true; selection: ModelSelection } | ({ ok: false; status: number } & ServerErrorBody);

export type ConfigStatus = Record<string, unknown>;

export interface ConfigRouteDeps {
  store: Pick<Store, "bots" | "patchBot" | "clearVoiceSelections">;
  cfg: AppConfig;
  registry: Pick<ProviderRegistry, "get" | "forgetSnapshots">;
  sessions: Pick<SessionRegistry, "revalidateEmailSessions">;
  decider: Pick<Decider, "testKey">;
  providerConfigs(): InstanceConfigMap;
  providerConfigBusy: BusyFlag;
  checkedModelSelection(raw: unknown, current?: { selection: ModelSelection; busy: boolean }, requireAvailableModel?: boolean): ModelSelectionCheck;
  policyModelRefusal(instance: { instanceId: string; driverKind: string }): string | undefined;
  configStatus(): ConfigStatus;
  /** A page read the server's settings: it is open, for the daily check-in. */
  opened?(): void;
  /** What this caller is shown: a client sees configured-or-not only. */
  configForAccess(status: ConfigStatus, auth: RequestAuth): unknown;
  /** Settings → Profile saves the signed-in person's own profile, never the server's: a member of a self-hosted server. A function: the profile is this caller's own, and calling it saves it, which the
   * route does only once the rest of the patch has passed. `"server"`: this caller is the server's owner, so the patch
   * goes on to the one profile. `"bad-name"`: the name given is not one a person may go by. False: nobody signed in to
   * save it for. */
  ownProfile?(auth: RequestAuth, profile: { name?: string; avatarUrl?: string; aboutMe?: string }): (() => void) | false | "server" | "bad-name";
  revokeEngineCapabilities(engines: ReadonlySet<string>): void;
  reloadProviders(before: Record<string, unknown>): Promise<void>;
  broadcast(payload: Record<string, unknown>): void;
  drainQueuedSends(): void;
}

export function createConfigRoutes(deps: ConfigRouteDeps): RouteHandler {
  const {
    cfg, registry, sessions, decider,
    providerConfigs, providerConfigBusy, checkedModelSelection, policyModelRefusal, configStatus,
    configForAccess, revokeEngineCapabilities, reloadProviders, broadcast, drainQueuedSends, ownProfile,
  } = deps;
  return async ({ req, res, url, path, method, auth, json, readBody }) => {
    // API keys are never echoed back: booleans only.
    if (method === "GET" && path === "/api/config") {
      deps.opened?.();
      return json(res, 200, configForAccess(configStatus(), auth));
    }
    if ((method === "PUT" || method === "PATCH") && path === "/api/config") {
      const body = await readBody(req);
      const patch = parseConfigPatchForPerson(body);
      if (patch.threadTitles?.model) {
        const checked = checkedModelSelection(patch.threadTitles.model, undefined, true);
        if (!checked.ok) return json(res, checked.status, refusalBody(checked));
        const target = registry.get(checked.selection.instanceId);
        if (!target?.enabled) return json(res, 400, { error: "Enable the engine before selecting it for thread titles." });
        const refusal = policyModelRefusal(target);
        if (refusal) return json(res, 403, { error: refusal, code: "managed_policy" });
        if (!target.generateText) return json(res, 400, { error: "This engine cannot generate thread titles." });
        const model = target.models.options.find((option) => option.id === checked.selection.model);
        if (model?.orgBlocked || model?.needsCliUpdate) return json(res, 400, { error: "This model is unavailable for thread titles." });
        patch.threadTitles.model = checked.selection;
      }
      // Set when the profile in this patch is the caller's own: held until the rest of the patch has passed, so a
      // refused patch saves no part of the profile it asked for. Telling whose profile it is does write one field of
      // its own, the address of the caller's verified claim (host/people-host.ts memberPerson), which the
      // Settings read writes anyway and which the patch does not name.
      let saveOwnProfile: (() => void) | null = null;
      if (patch.profile && ownProfile) {
        // The address is the verified claim's; a profile names no other.
        const { email: _email, ...own } = patch.profile;
        const taken = ownProfile(auth, own);
        if (taken === "bad-name") return json(res, 400, { error: `Your name is at most ${DISPLAY_NAME_MAX} characters, without control characters` });
        if (!taken) return json(res, 403, { error: "Sign in to this server to have a profile." });
        if (taken !== "server") {
          // As the writer will keep it (people-about.ts), so the length refused here is the length that reaches disk.
          if (own.aboutMe !== undefined && normalizeAboutMe(own.aboutMe).length > ABOUT_ME_MAX) {
            return json(res, 400, { error: `About you is at most ${ABOUT_ME_MAX} characters` });
          }
          saveOwnProfile = taken;
          delete patch.profile;
          if (!Object.keys(patch).length) {
            saveOwnProfile();
            broadcast({ kind: "config", ...configStatus() });
            return json(res, 200, configForAccess(configStatus(), auth));
          }
        }
      }
      // Saved, it would be overruled by the environment at once: say so instead of answering 200 with nothing changed.
      const signInPinned = signInEnvRefusal(patch.signIn);
      if (signInPinned) return json(res, 409, { error: signInPinned, code: "signin_env" });
      const seatsFull = seatInviteRefusal(patch.signIn);
      if (seatsFull) return json(res, 409, { ...userError("serverError.seats.full", { seats: String(seatsFull.seats), used: String(seatsFull.used) }), code: "seats_full" });
      if (patch.newBotDefaults) {
        if (patch.newBotDefaults.profile.modelSelection) {
          const checked = checkedModelSelection(patch.newBotDefaults.profile.modelSelection);
          if (!checked.ok) return json(res, checked.status, refusalBody(checked));
          patch.newBotDefaults.profile.modelSelection = checked.selection;
        }
        for (const skill of patch.newBotDefaults.skills) {
          const parsed = parseSkillMd(skill.text);
          if ("error" in parsed || parsed.name !== skill.name) return json(res, 400, { error: "Skill name does not match its contents" });
        }
      }
      if (patch.automaticRecovery?.enabled) {
        const checked = checkedModelSelection(patch.automaticRecovery.backup, undefined, true);
        if (!checked.ok) return json(res, checked.status, refusalBody(checked));
        const target = registry.get(checked.selection.instanceId)!;
        if (!target.enabled) return json(res, 400, { error: "Enable the backup engine before selecting it for recovery." });
        const refusal = policyModelRefusal(target);
        if (refusal) return json(res, 403, { error: refusal, code: "managed_policy" });
        patch.automaticRecovery.backup = checked.selection;
      }
      if (!Object.keys(patch).length) return json(res, 400, { error: "nothing to save" });
      if (patch.decider) {
        const planned = deciderSavePatch(patch.decider, cfg.decider, { included: deciderIncludedHere(), shared: deciderBorrowedKey(cfg) });
        if (!planned.ok) return json(res, 400, refusalBody(planned));
        patch.decider = planned.patch;
      }
      if (providerConfigBusy.get()) return json(res, 409, { error: "provider settings are already being updated" });
      if (patch.composio !== undefined) return json(res, 400, { error: "Connected apps are not available in this app." });
      providerConfigBusy.set(true);
      try {
        const deciderKey = patch.decider ? deciderPatchKey(patch.decider, cfg.decider) : null;
        if (deciderKey) {
          const check = await decider.testKey(deciderKey.check);
          if (!check.ok && check.reason === "rejected") {
            return json(res, 400, { ...userError(DECIDER_KEY_ERROR[deciderKey.provider]), code: "decider_rejected" });
          }
        }
        // Only the named keys change; merged with no await before the save.
        if (patch.opencodeGo?.providerKeys) {
          const merged = mergeOpenCodeProviderKeys(cfg, patch.opencodeGo.providerKeys);
          if (!merged.ok) return json(res, 400, { error: merged.error });
          patch.opencodeGo = { ...patch.opencodeGo, providerKeys: merged.keys };
        }
        const resetKeys = PROVIDER_KEY_KINDS.flatMap((kind) => {
          const next = patch[kind]?.key;
          return next === undefined ? [] : [cfg[kind]?.key, next];
        });
        const enginesBefore = engineLaunches(providerConfigs());
        // Only the desktop's own save has put the key in the encrypted store; a phone's must land in config.json.
        const externalSecretStorage = url.searchParams.get("secretStorage") === "external";
        // Every check on the rest of the patch has passed, so the profile goes first. A failure after it leaves the
        // profile saved and the settings beside it unsaved: a member's own two fields, never a setting of this server's.
        saveOwnProfile?.();
        if (externalSecretStorage) {
          // Supplied credentials are already in the OS-encrypted store: tombstone them so no older plaintext survives the merge.
          const persisted = structuredClone(patch);
          if (persisted.openai?.key !== undefined) persisted.openai.key = "";
          if (persisted.anthropic?.key !== undefined) persisted.anthropic.key = "";
          if (persisted.openrouter?.key !== undefined) persisted.openrouter.key = "";
          if (persisted.mistral?.key !== undefined) persisted.mistral.key = "";
          if (persisted.minimax?.key !== undefined) persisted.minimax.key = "";
          if (persisted.cerebras?.key !== undefined) persisted.cerebras.key = "";
          if (persisted.groq?.key !== undefined) persisted.groq.key = "";
          if (persisted.greenference?.key !== undefined) persisted.greenference.key = "";
          if (persisted.modelgo?.key !== undefined) persisted.modelgo.key = "";
          if (persisted.meta?.key !== undefined) persisted.meta.key = "";
          if (persisted.deepseek?.key !== undefined) persisted.deepseek.key = "";
          if (persisted.openaiCompat?.key !== undefined) persisted.openaiCompat.key = "";
          if (persisted.xai?.key !== undefined) persisted.xai.key = "";
          if (persisted.opencodeGo?.apiKey !== undefined) persisted.opencodeGo.apiKey = "";
          if (persisted.decider?.key !== undefined) persisted.decider.key = "";
          if (persisted.decider?.openrouterKey !== undefined) persisted.decider.openrouterKey = "";
          if (persisted.decider?.workersAiToken !== undefined) persisted.decider.workersAiToken = "";
          if (persisted.decider?.customKey !== undefined) persisted.decider.customKey = "";
          if (persisted.treg?.key !== undefined) persisted.treg.key = "";
          saveConfig(persisted);
        } else {
          saveConfig(patch);
        }
        // loadConfig prefers env over the file for credentials, so the env must follow the save.
        syncCredentialEnv(patch);
        Object.assign(cfg, loadConfig());
        for (const key of resetKeys) if (key) forgetKey(key);
        // null took the key out of the file; Object.assign above cannot take it out of the running config.
        for (const key of ["teammateSkills", "maxTurnToolCalls"] as const) if (patch[key] === null) delete cfg[key];
        // A saved key reaches an engine through the environment its status read uses, often with no reload.
        if (patchMayChangeEngineStatus(patch)) registry.forgetSnapshots();
        if (patch.signIn !== undefined) sessions.revalidateEmailSessions();
        const changedEngines = new Set(changedInstanceIds(enginesBefore, engineLaunches(providerConfigs())));
        // Revoked before any await: a changed engine's old children are invalid at once.
        revokeEngineCapabilities(changedEngines);
        // A failed reload is reported only after the saved config is broadcast.
        let mandatoryError: unknown = null;
        if (changedEngines.size > 0) {
          try {
            await reloadProviders(enginesBefore);
          } catch (error) {
            mandatoryError = error;
          }
        }
        const status = configStatus();
        broadcast({ kind: "config", ...status });
        if (patch.threads !== undefined) drainQueuedSends();
        if (mandatoryError) throw mandatoryError;
        return json(res, 200, configForAccess(status, auth));
      } finally {
        providerConfigBusy.set(false);
      }
    }
    return PASS;
  };
}
