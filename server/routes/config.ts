import { liveSavePatch } from "../live-config.ts";
import { DISPLAY_NAME_MAX } from "../host/person-names.ts";
import { ABOUT_ME_MAX, normalizeAboutMe } from "../people-about.ts";
import { signInEnvRefusal } from "../sign-in-env.ts";
import { seatInviteRefusal } from "../license-seats.ts";
import * as boat from "../boat.ts";
import { BOAT_SIGN_IN_MARK } from "../../shared/boat-sign-in.ts";
import { boatSignIn } from "../boat-sign-in-use.ts";
import { boatCreateRecoverySnapshot, retireDeletedBoatCreate } from "../boat-create-idempotency.ts";
import { boatDeletionSnapshot } from "../boat-delete-journal.ts";
import { boatAccountResourceChangeError, vpsAliasLeftBehindNotice, vpsAliasResourceChangeError } from "../cloud-backend.ts";
import * as composio from "../composio.ts";
import { PERSONAL_KEY_SHARED_REFUSAL, composioKeyKindRefusal, personalKeyPatch, userForSavedKey } from "../composio-users.ts";
import { isPersonalKey, keyFormatRefusal } from "../composio-project.ts";
import { personalKeysHeld } from "../composio-session.ts";
import {
  changedInstanceIds,
  engineLaunches,
  isValidSshAlias,
  loadConfig,
  localVmMode,
  mergeOpenCodeProviderKeys,
  saveConfig,
  syncCredentialEnv,
  vpsSshAlias,
  type AppConfig,
} from "../config.ts";
import type { InstanceConfigMap, ModelSelection } from "../contracts.ts";
import { type RequestAuth } from "../request-auth.ts";
import { parseConfigPatchForPerson } from "../decider/config-errors.ts";
import { teamPersonalHint } from "../../shared/cloud-hints.ts";
import { DECIDER_KEY_ERROR, deciderIncludedHere, deciderPatchKey, deciderSavePatch, deciderBorrowedKey, type Decider } from "../decider/index.ts";
import type { ProviderRegistry } from "../harness/registry.ts";
import { HOSTED_PROVIDER_SETTINGS_ERROR } from "../hosted-models.ts";
import { forgetKey } from "../key-rejections.ts";
import type { ComputerIdleTimer } from "../computer-idle.ts";
import { PROVIDER_KEY_KINDS } from "../provider-key-check.ts";
import type { SessionRegistry } from "../sessions.ts";
import type { SharedComputerControl } from "../shared-computer-control.ts";
import type { SharedComputers } from "../shared-computers.ts";
import { parseSkillMd } from "../skills.ts";
import type { BotRecord, Store } from "../store.ts";
import * as tts from "../tts/index.ts";
import { DEFAULT_DEEPSEEK_VOICE } from "../../shared/deepseek-voice.ts";
import * as vps from "../vps-computer.ts";
import { vpsHostLimitProblem } from "../vps-host-limits.ts";
import { refusalBody, userError } from "../user-errors.ts";
import type { ServerErrorBody } from "../../shared/server-text.ts";
import { patchMayChangeEngineStatus } from "./config-engine-effect.ts";
import { PASS, type RouteHandler } from "./table.ts";

export interface BusyFlag {
  get(): boolean;
  set(busy: boolean): void;
}

export type RemoteComputerProvider = "box" | "vps";

export type ModelSelectionCheck = { ok: true; selection: ModelSelection } | ({ ok: false; status: number } & ServerErrorBody);

export type ConfigStatus = Record<string, unknown>;

export interface ConfigRouteDeps {
  store: Pick<Store, "bots" | "patchBot" | "clearVoiceSelections">;
  cfg: AppConfig;
  registry: Pick<ProviderRegistry, "get" | "forgetSnapshots">;
  sessions: Pick<SessionRegistry, "revalidateEmailSessions">;
  decider: Pick<Decider, "testKey">;
  sharedComputers: Pick<SharedComputers, "close">;
  sharedComputerControl: Pick<SharedComputerControl, "close">;
  hostedModels: boolean;
  cloudHome: boolean;
  /** Security: a Team Cloud, or any server more than one person signs in to, never takes over another Composio user, since
   * every member's bots would then get that person's apps. */
  composioProjectShared: () => boolean;
  lendingEnabled(): boolean;
  providerConfigs(): InstanceConfigMap;
  vpsIdleMs(): number;
  vpsIdles: ConfigRouteDeps["localVmIdles"];
  vpsServerSwitched?(bot: BotRecord): void;
  localVmIdleMs(): number;
  localVmIdles: { values(): Iterable<Pick<ComputerIdleTimer, "setIdleMs">> };
  localVmActiveThreads: { readonly size: number };
  localVmLifecycleBusy: { readonly size: number };
  localVmImageBusy: Pick<BusyFlag, "get">;
  localVmModeChangeBusy: Pick<BusyFlag, "set">;
  /** Called before a Local VM mode change is saved; once it is saved, the returned call ends the holds no path reads any more. */
  localVmModeChanging(): () => void;
  providerConfigBusy: BusyFlag;
  computerProviderConfigTransitions: Pick<Set<RemoteComputerProvider>, "add" | "delete">;
  managedBoatOwners(): boat.ManagedBoatOwner[];
  providerOperationConflict(provider: RemoteComputerProvider): string | null;
  perBotLocalVmCountForModeChange(): Promise<number | null>;
  checkedModelSelection(raw: unknown, current?: { selection: ModelSelection; busy: boolean }, requireAvailableModel?: boolean): ModelSelectionCheck;
  policyModelRefusal(instance: { instanceId: string; driverKind: string }): string | undefined;
  configStatus(): ConfigStatus;
  /** A page read the server's settings: it is open, for the daily check-in. */
  opened?(): void;
  /** What this caller is shown: a client sees configured-or-not only; on a Team Cloud the profile is the caller's own. */
  configForAccess(status: ConfigStatus, auth: RequestAuth): unknown;
  /** Settings → Profile saves the signed-in person's own profile, never the server's: every person on a Team Cloud, and
   * a member of a self-hosted server. A function: the profile is this caller's own, and calling it saves it, which the
   * route does only once the rest of the patch has passed. `"server"`: this caller is the server's owner, so the patch
   * goes on to the one profile. `"bad-name"`: the name given is not one a person may go by. False: nobody signed in to
   * save it for. */
  ownProfile?(auth: RequestAuth, profile: { name?: string; avatarUrl?: string; aboutMe?: string }): (() => void) | false | "server" | "bad-name";
  /** On a Team Cloud: the welcome's own hints (TEAM_PERSONAL_HINTS) go to this person's record, never the team's; false
   * for a caller with no team session. */
  ownHints?(auth: RequestAuth, hints: string[]): boolean;
  resyncOpenCodeProviderKeys(): void;
  revokeEngineCapabilities(engines: ReadonlySet<string>): void;
  reloadProviders(before: Record<string, unknown>): Promise<void>;
  broadcast(payload: Record<string, unknown>): void;
  drainQueuedSends(): void;
}

/** The label that lists only this installation's VPS computers, or null when its ID can't be read. */
function vpsEnvironmentFilter(): string | null {
  try { return `label=${vps.VPS_ENVIRONMENT_LABEL}=${vps.vpsEnvironmentId()}`; } catch { return null; }
}

export function createConfigRoutes(deps: ConfigRouteDeps): RouteHandler {
  const {
    store, cfg, registry, sessions, decider,
    sharedComputers, sharedComputerControl, hostedModels, cloudHome: CLOUD_HOME, composioProjectShared, lendingEnabled, providerConfigs,
    vpsIdleMs, vpsIdles, localVmIdleMs, localVmIdles, localVmActiveThreads, localVmLifecycleBusy, localVmImageBusy, localVmModeChangeBusy, localVmModeChanging,
    providerConfigBusy, computerProviderConfigTransitions, managedBoatOwners, providerOperationConflict,
    perBotLocalVmCountForModeChange, checkedModelSelection, policyModelRefusal, configStatus,
    configForAccess, resyncOpenCodeProviderKeys, revokeEngineCapabilities, reloadProviders, broadcast, drainQueuedSends, ownProfile, ownHints,
  } = deps;
  return async ({ req, res, url, path, method, auth, json, readBody }) => {
    // API keys are never echoed back: booleans only.
    if (method === "GET" && path === "/api/config") {
      deps.opened?.();
      return json(res, 200, configForAccess(configStatus(), auth));
    }
    if ((method === "PUT" || method === "PATCH") && path === "/api/config") {
      const body = await readBody(req);
      if (hostedModels && ["instances", "anthropic", "openai", "openrouter", "openaiCompat", "xai", "mistral", "minimax", "cerebras", "groq", "greenference", "modelgo", "meta", "opencodeGo"].some(key => Object.hasOwn(body, key))) return json(res, 403, { error: HOSTED_PROVIDER_SETTINGS_ERROR });
      const patch = parseConfigPatchForPerson(body);
      if (patch.browserProfiles !== undefined || patch.browserEngine !== undefined || patch.features?.browser !== undefined) {
        return json(res, 400, { error: "This server has no built-in browser." });
      }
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
      // its own, the address of the caller's verified claim (host/cloud-team-host.ts selfHostedPerson), which the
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
      if (patch.onboarding?.hintsSeen && ownHints) {
        const mine = patch.onboarding.hintsSeen.filter(teamPersonalHint);
        if (mine.length && ownHints(auth, mine)) {
          // The team's record keeps what it had of these; only this person's changes.
          const kept = (cfg.onboarding?.hintsSeen ?? []).filter(teamPersonalHint);
          patch.onboarding = { ...patch.onboarding, hintsSeen: [...new Set([...patch.onboarding.hintsSeen.filter((hint) => !teamPersonalHint(hint)), ...kept])] };
        }
      }
      if (CLOUD_HOME && (patch.signIn?.admins?.length || patch.signIn?.members?.length)) {
        return json(res, 403, { ...userError("serverError.cloud.personal"), code: "cloud_personal" });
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
      if (hostedModels && patch.defaultModelSelection) {
        const checked = checkedModelSelection(patch.defaultModelSelection);
        if (!checked.ok) return json(res, checked.status, refusalBody(checked));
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
      const changingVoiceProvider = patch.tts?.provider !== undefined
        && patch.tts.provider !== tts.voiceProvider(cfg);
      if (changingVoiceProvider && patch.tts?.voice === undefined) {
        // Voice ids are provider-owned: never carry one from one catalog into another.
        patch.tts = { ...patch.tts, voice: patch.tts?.provider === "deepseek" ? DEFAULT_DEEPSEEK_VOICE : "" };
      }
      if (changingVoiceProvider && patch.tts?.model === undefined) patch.tts = { ...patch.tts, model: "" };
      if (providerConfigBusy.get()) return json(res, 409, { error: "provider settings are already being updated" });
      if (patch.vps !== undefined || patch.vpsServers !== undefined) {
        providerConfigBusy.set(true);
        const overHost = await vpsHostLimitProblem(cfg, patch).finally(() => providerConfigBusy.set(false));
        if (overHost) return json(res, 400, overHost);
      }
      if (patch.box?.token !== undefined) patch.box.token = patch.box.token.trim();
      if (patch.box?.token === BOAT_SIGN_IN_MARK) return json(res, 400, { error: "That doesn't look like a Boat API key: they start with boat_.", code: "key_rejected" });
      // "Sign in with Boat" may be the credential in use, with or without a saved key: it is named by its mark, so a key
      // saved over it, or removed from beside it, is checked as the change of account it is.
      const currentBoatToken = cfg.box?.signIn ? BOAT_SIGN_IN_MARK : cfg.box?.token?.trim() ?? "";
      const nextBoatToken = patch.box?.token === undefined ? currentBoatToken : patch.box.token || (boatSignIn()?.connected() ? BOAT_SIGN_IN_MARK : "");
      const changingBoatToken = patch.box?.token !== undefined && nextBoatToken !== currentBoatToken;
      // The checks below call Boat with the sign-in. A token due for renewal must be saved before it is used, and the
      // packaged app's save waits for this very request: renew it outside the request and ask for the save again.
      if (changingBoatToken && [currentBoatToken, nextBoatToken].includes(BOAT_SIGN_IN_MARK) && url.searchParams.get("secretStorage") === "external" && boatSignIn()?.renewalDue()) {
        void boatSignIn()?.accessToken().catch(() => undefined);
        return json(res, 503, { error: "Your Boat account sign-in is being renewed. Save the key again in a moment." });
      }
      const currentVpsAlias = vpsSshAlias(cfg);
      const nextVpsAlias = patch.vps === undefined
        ? currentVpsAlias
        : vpsSshAlias({ ...cfg, vps: patch.vps });
      const changingVpsAlias = patch.vps !== undefined && nextVpsAlias !== currentVpsAlias;
      const transitioningProviders: RemoteComputerProvider[] = [
        ...(changingBoatToken ? ["box" as const] : []),
        ...(changingVpsAlias ? ["vps" as const] : []),
      ];
      providerConfigBusy.set(true);
      const changingLocalVmMode = patch.localVm?.mode !== undefined && patch.localVm.mode !== localVmMode(cfg);
      if (changingLocalVmMode) localVmModeChangeBusy.set(true);
      // Set once the alias change is saved: every reply after that, a failed one too, must carry it.
      let savedVpsNotice: string | null = null;
      try {
        for (const provider of transitioningProviders) {
          const conflict = providerOperationConflict(provider);
          if (conflict) return json(res, 409, { error: conflict });
        }
        for (const provider of transitioningProviders) computerProviderConfigTransitions.add(provider);

        let vpsLeftOn: string | null = null;
        if (changingVpsAlias && currentVpsAlias) {
          const inventory = await vps.listManagedVpsComputers(
            { vps: { sshAlias: currentVpsAlias } },
            managedBoatOwners(),
          );
          if (inventory.unreachable) {
            vpsLeftOn = currentVpsAlias;
          } else if (!inventory.available) {
            return json(res, 503, {
              error: `${inventory.problem ?? "VPS computer inventory is unavailable"}. Keep the current SSH config alias and retry`,
            });
          } else {
            const resourceError = vpsAliasResourceChangeError(inventory.instances.length);
            if (resourceError) return json(res, 409, { error: resourceError });
          }
        }

        let boatRecovery = changingBoatToken ? boatCreateRecoverySnapshot() : [];
        let boatDeletions = changingBoatToken ? boatDeletionSnapshot() : [];
        if (changingBoatToken && boatDeletions.length > 0 && !nextBoatToken) {
          return json(res, 409, {
            error: "finish or retry pending cloud computer deletion before removing the Boat account",
          });
        }
        let replacementProvedByDeletion = false;
        if (changingBoatToken && boatDeletions.length > 0 && nextBoatToken) {
          try {
            await boat.verifyBoatDeletionCredential({ box: { token: nextBoatToken } });
            replacementProvedByDeletion = true;
            // Re-snapshot: verification may have retired the deletion fence and its create receipt.
            boatRecovery = boatCreateRecoverySnapshot();
            boatDeletions = boatDeletionSnapshot();
          } catch (error) {
            return json(res, (error as { status?: number })?.status ?? 503, {
              error: error instanceof Error ? error.message : String(error),
            });
          }
        }
        let currentBoatInventory: boat.ManagedBoatInventory | null = null;
        let replacingRejectedBoatToken = false;
        let currentBoatResources: Array<{ boxId: string; name: string }> | null = null;
        const journalBoatResources: Array<{ boxId: string; name: string }> = [];
        const deletingBoatIds = new Set(boatDeletions.map((entry) => entry.boxId));
        if (changingBoatToken && currentBoatToken) {
          currentBoatInventory = await boat.listManagedBoats(
            { box: { token: currentBoatToken } },
            managedBoatOwners(),
          );
          if (!currentBoatInventory.available) {
            replacingRejectedBoatToken = currentBoatInventory.credentialRejected === true && Boolean(nextBoatToken);
            if (!replacementProvedByDeletion && !replacingRejectedBoatToken) {
              return json(res, 503, {
                error: `${currentBoatInventory.problem ?? "cloud computer inventory is unavailable"}. Keep the current Boat account and retry`,
              });
            }
            // A rejected old key cannot authorize its own rotation.
            currentBoatInventory = null;
          }
          if (currentBoatInventory) {
            const currentById = new Map(
              currentBoatInventory.instances.map((instance) => [instance.boxId, { boxId: instance.boxId, name: instance.name }]),
            );
            for (const recovery of boatRecovery) {
              if (!recovery.boxId) continue;
              // The replacement credential already proved this exact deletion target.
              if (replacementProvedByDeletion && deletingBoatIds.has(recovery.boxId)) continue;
              const inspected = await boat.inspectBoatIdentity({ box: { token: currentBoatToken } }, recovery.boxId);
              if (!inspected.available) {
                return json(res, 503, {
                  error: `${inspected.problem ?? "a remembered cloud computer could not be verified"}. Keep the current Boat account and retry`,
                });
              }
              if (!inspected.identity) {
                // Reconcile stale receipts while the current credential still works.
                retireDeletedBoatCreate(recovery.boxId);
                continue;
              }
              const listed = currentById.get(inspected.identity.boxId);
              if (listed && listed.name !== inspected.identity.name) {
                return json(res, 503, { error: "boat.dev returned conflicting cloud computer identities; keep the current Boat account and retry" });
              }
              currentById.set(inspected.identity.boxId, inspected.identity);
              journalBoatResources.push(inspected.identity);
            }
            currentBoatResources = [...currentById.values()];
          }
        }

        if (changingLocalVmMode) {
          if (localVmActiveThreads.size > 0 || localVmLifecycleBusy.size > 0 || localVmImageBusy.get()) {
            return json(res, 409, { error: "stop Local VM turns and setup actions before changing the Local VM isolation mode" });
          }
          if (localVmMode(cfg) === "per-bot" && patch.localVm?.mode === "shared") {
            const existing = await perBotLocalVmCountForModeChange();
            if (existing === null) {
              return json(res, 409, {
                error: "start the container runtime and delete every per-bot VM before switching to shared mode",
              });
            }
            if (existing > 0) {
              return json(res, 409, {
                error: `delete the ${existing} per-bot Local VM${existing === 1 ? "" : "s"} before switching to shared mode`,
              });
            }
          }
        }
      const requestedComposioKey = patch.composio?.apiKey;
      if (requestedComposioKey !== undefined) {
        if (requestedComposioKey.trim()) {
          try {
            const malformed = keyFormatRefusal(requestedComposioKey);
            if (malformed) return json(res, 400, { error: malformed });
            const wrongKind = composioKeyKindRefusal(requestedComposioKey);
            if (wrongKind) return json(res, 400, { error: wrongKind, code: "composio_key_kind" });
            const shared = composioProjectShared();
            if (isPersonalKey(requestedComposioKey)) {
              // Security: a personal key opens one person's own apps; on a server several people share, everyone's bots would get them.
              if (shared || personalKeysHeld()) return json(res, 403, { error: PERSONAL_KEY_SHARED_REFUSAL, code: "composio_personal_key_shared" });
              patch.composio = { ...patch.composio, ...await personalKeyPatch(requestedComposioKey, cfg.composio, patch.composio?.personal?.orgId) };
            } else {
              // A personal key's user is Composio For You's, never one of a project's.
              const current = isPersonalKey(cfg.composio?.apiKey ?? "") ? undefined : cfg.composio;
              // Security: on a server several people share, the project's other users hold other people's apps.
              const chosen = shared ? { current, discovered: false } : await userForSavedKey(requestedComposioKey, current);
              const prepared = await composio.prepareProjectSession(requestedComposioKey, chosen.current, undefined, { reuseEarlierUser: !shared && !chosen.discovered });
              patch.composio = { ...patch.composio, ...prepared, personal: {} };
            }
          } catch (error) {
            const { status, code } = error as { status?: unknown; code?: unknown };
            return json(res, typeof status === "number" ? status : 400, { error: error instanceof Error ? error.message : String(error), ...(typeof code === "string" ? { code } : {}) });
          }
        } else {
          patch.composio = { ...patch.composio, apiKey: "", sessionId: "", personal: {} };
        }
      }
      const newBoatToken = patch.box?.token;
      if (newBoatToken?.trim()) {
        const check = await boat.verifyToken(newBoatToken);
        if (!check.ok) return json(res, 400, { error: check.message, ...(check.rejected ? { code: "key_rejected" } : {}) });
      }
      if (replacingRejectedBoatToken) {
        // An expired credential cannot authorize its own replacement: probe without adopting or retiring identities.
        const replacement = await boat.listManagedBoats(
          { box: { token: nextBoatToken } }, managedBoatOwners(), { adoptLegacy: false },
        );
        if (!replacement.available) return json(res, 503, { error: replacement.problem ?? "Could not verify the replacement Boat key. Your saved key and computers are unchanged." });
      }
      if (changingBoatToken && (!currentBoatToken || replacementProvedByDeletion || replacingRejectedBoatToken) && boatRecovery.length > 0) {
        if (!nextBoatToken) {
          return json(res, 409, { error: "restore the Boat account that owns the remembered cloud computers before clearing it" });
        }
        for (const recovery of boatRecovery) {
          if (!recovery.boxId) {
            return json(res, 409, { error: "finish reconciling pending cloud computer creation before changing the Boat account" });
          }
          if (replacementProvedByDeletion && deletingBoatIds.has(recovery.boxId)) continue;
          const inspected = await boat.inspectBoatIdentity({ box: { token: nextBoatToken } }, recovery.boxId);
          if (!inspected.available) {
            return json(res, 503, {
              error: `${inspected.problem ?? "a remembered cloud computer could not be verified"}. Retry with the Boat account that created it`,
            });
          }
          if (!inspected.identity || !(await boat.boatNameMatchesBot(recovery.botId, inspected.identity.name))) {
            return json(res, 409, { error: "that Boat token cannot access the remembered cloud computers from this installation" });
          }
        }
      }
      if (changingBoatToken && currentBoatInventory && currentBoatResources) {
        let replacementResources: Array<{ boxId: string; name: string }> | null = null;
        if (nextBoatToken) {
          const replacementInventory = await boat.listManagedBoats(
            { box: { token: nextBoatToken } },
            managedBoatOwners(),
            { adoptLegacy: false },
          );
          if (!replacementInventory.available) {
            return json(res, 503, {
              error: `${replacementInventory.problem ?? "cloud computer inventory is unavailable"}. Keep the current Boat account and retry`,
            });
          }
          replacementResources = replacementInventory.instances.map((instance) => ({
            boxId: instance.boxId,
            name: instance.name,
          }));
          const replacementById = new Map(
            replacementResources.map((instance) => [instance.boxId, { boxId: instance.boxId, name: instance.name }]),
          );
          for (const identity of journalBoatResources) {
            const inspected = await boat.inspectBoatIdentity({ box: { token: nextBoatToken } }, identity.boxId);
            if (!inspected.available) {
              return json(res, 503, {
                error: `${inspected.problem ?? "a remembered cloud computer could not be verified"}. Keep the current Boat account and retry`,
              });
            }
            if (!inspected.identity || inspected.identity.name !== identity.name) {
              return json(res, 409, { error: "the replacement Boat token does not access the same cloud computers" });
            }
            replacementById.set(inspected.identity.boxId, inspected.identity);
          }
          replacementResources = [...replacementById.values()];
        }
        const resourceError = boatAccountResourceChangeError(
          currentBoatResources,
          replacementResources,
        );
        if (resourceError) return json(res, 409, { error: resourceError });
      }
      // Validated against each voice provider's own credential, so no service is ever sent another's key.
      const newTts = patch.tts;
      if (newTts?.key?.trim()) {
        const check = await tts.verifyKey("elevenlabs", newTts.key.trim());
        if (!check.ok) return json(res, 400, { error: check.message });
      }
      if (newTts?.fishKey?.trim()) {
        const check = await tts.verifyKey("fish", newTts.fishKey.trim());
        if (!check.ok) return json(res, 400, { error: check.message });
      }
      if (newTts?.geminiKey !== undefined) newTts.geminiKey = newTts.geminiKey.trim();
      if (newTts?.geminiKey) {
        const check = await tts.verifyKey("gemini", newTts.geminiKey);
        if (!check.ok) return json(res, 400, { error: check.message });
      }
      if (newTts?.cartesiaKey) {
        const check = await tts.verifyKey("cartesia", newTts.cartesiaKey);
        if (!check.ok) return json(res, 400, { error: check.message });
      }
      const deciderKey = patch.decider ? deciderPatchKey(patch.decider, cfg.decider) : null;
      if (deciderKey) {
        const check = await decider.testKey(deciderKey.check);
        if (!check.ok && check.reason === "rejected") {
          return json(res, 400, { ...userError(DECIDER_KEY_ERROR[deciderKey.provider]), code: "decider_rejected" });
        }
      }
      // Observed again after the awaits: catches an operation that already held a claim.
      for (const provider of transitioningProviders) {
        const conflict = providerOperationConflict(provider);
        if (conflict) return json(res, 409, { error: conflict });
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
      // Ready before the save: once it commits, nothing that fails later may lose what the old server may still hold.
      const vpsNotice = vpsLeftOn
        ? vpsAliasLeftBehindNotice(nextVpsAlias ? "Saved" : "Removed", vpsLeftOn, vpsEnvironmentFilter(), `label=${vps.VPS_MANAGED_LABEL}=1`)
        : null;
      const enginesBefore = engineLaunches(providerConfigs());
      const localVmModeChanged = changingLocalVmMode ? localVmModeChanging() : null;
      // Only the desktop's own save has put the key in the encrypted store; a phone's must land in config.json.
      const externalSecretStorage = url.searchParams.get("secretStorage") === "external";
      // Every check on the rest of the patch has passed, so the profile goes first. A failure after it leaves the
      // profile saved and the settings beside it unsaved: a member's own two fields, never a setting of this server's.
      saveOwnProfile?.();
      if (patch.live) patch.live = liveSavePatch(cfg.live, patch.live);
      // Before the provider commit, so a failed write never leaves a foreign voice id to speak.
      if (changingVoiceProvider) store.clearVoiceSelections();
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
        if (persisted.composio?.apiKey !== undefined) persisted.composio.apiKey = "";
        if (persisted.box?.token !== undefined) persisted.box.token = "";
        if (persisted.opencodeGo?.apiKey !== undefined) persisted.opencodeGo.apiKey = "";
        if (persisted.tts?.key !== undefined) persisted.tts.key = "";
        if (persisted.tts?.fishKey !== undefined) persisted.tts.fishKey = "";
        if (persisted.tts?.geminiKey !== undefined) persisted.tts.geminiKey = "";
        if (persisted.tts?.cartesiaKey !== undefined) persisted.tts.cartesiaKey = "";
        if (persisted.decider?.key !== undefined) persisted.decider.key = "";
        if (persisted.decider?.openrouterKey !== undefined) persisted.decider.openrouterKey = "";
        if (persisted.decider?.workersAiToken !== undefined) persisted.decider.workersAiToken = "";
        if (persisted.decider?.customKey !== undefined) persisted.decider.customKey = "";
        if (persisted.imageGen?.key !== undefined) persisted.imageGen.key = "";
        if (persisted.imageGen?.customApiKey !== undefined) persisted.imageGen.customApiKey = "";
        if (persisted.imageGen?.geminiKey !== undefined) persisted.imageGen.geminiKey = "";
        if (persisted.live?.key !== undefined) persisted.live.key = "";
        if (persisted.treg?.key !== undefined) persisted.treg.key = "";
        saveConfig(persisted);
        savedVpsNotice = vpsNotice;
        syncCredentialEnv(patch);
        Object.assign(cfg, loadConfig());
      } else {
        saveConfig(patch);
        savedVpsNotice = vpsNotice;
        // loadConfig prefers env over the file for credentials, so the env must follow the save.
        syncCredentialEnv(patch);
        Object.assign(cfg, loadConfig());
      }
      if (patch.box?.token) {
        // The key was set last, so it is the one used from now on. Never awaited: the packaged app saves this key and the
        // sign-in through one queue, and this request is inside that queue's turn.
        void boatSignIn()?.preferKey().catch(() => undefined);
        Object.assign(cfg, loadConfig());
      }
      for (const key of resetKeys) if (key) forgetKey(key);
      // null took the key out of the file; Object.assign above cannot take it out of the running config.
      for (const key of ["teammateSkills", "maxTurnToolCalls"] as const) if (patch[key] === null) delete cfg[key];
      localVmModeChanged?.();
      // A saved key reaches an engine through the environment its status read uses, often with no reload.
      if (patchMayChangeEngineStatus(patch)) registry.forgetSnapshots();
      if (changingVpsAlias) {
        for (const bot of store.bots) {
          if (!isValidSshAlias(bot.vpsAlias)) deps.vpsServerSwitched?.(bot);
        }
      }
      if (patch.vpsIdle?.timeoutMinutes !== undefined) {
        for (const idle of vpsIdles.values()) idle.setIdleMs(vpsIdleMs());
      }
      if (patch.localVm?.idleTimeoutMinutes !== undefined) {
        for (const idle of localVmIdles.values()) idle.setIdleMs(localVmIdleMs());
      }
      if (patch.signIn !== undefined) {
        sessions.revalidateEmailSessions();
        resyncOpenCodeProviderKeys();
      }
      if (!lendingEnabled()) {
        sharedComputers.close();
        sharedComputerControl.close();
      }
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
      if (patch.threads !== undefined) {
        drainQueuedSends();
      }
      if (mandatoryError) throw mandatoryError;
      return json(res, 200, { ...(configForAccess(status, auth) as object), ...(savedVpsNotice ? { notice: savedVpsNotice } : {}) });
      } catch (error) {
        if (!savedVpsNotice) throw error;
        // The alias change is already saved, so this reply is the only place left to say what the old server may still hold.
        const status = typeof (error as { status?: unknown }).status === "number" ? (error as { status: number }).status : 500;
        return json(res, status, { error: error instanceof Error ? error.message : String(error), notice: savedVpsNotice });
      } finally {
        for (const provider of transitioningProviders) computerProviderConfigTransitions.delete(provider);
        if (changingLocalVmMode) localVmModeChangeBusy.set(false);
        providerConfigBusy.set(false);
      }
    }
    return PASS;
  };
}
