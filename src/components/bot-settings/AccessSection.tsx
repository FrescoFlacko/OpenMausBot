import { useState } from "react";
import { browserUnavailableReason } from "@/lib/feature-flags";
import { FolderOpen } from "lucide-react";

import type { Bot } from "@/state/store";
import { useBotEditor } from "./BotEditorContext";
import { VpsAliasField } from "./VpsAliasField";
import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import { instanceSupportsLocalComputer, localComputerDisabledReason, localComputerSelectable } from "@/lib/local-computer";
import { placeBlocked, placeFacts, placeHasIssue, placeViewFor, usePlaceSeat, type PlaceSeat } from "@/lib/place-view";
import { shortPath } from "@/lib/short-path";
import { isOwnThreadFolder } from "../../../shared/thread-folder";
import { useDesktopCapabilities } from "../DesktopCapabilities";
import { CloudBackendPicker } from "../CloudBackendPicker";
import { placeManagedBy, worksOnChoices, WorksOnGrid, worksOnHintKey, worksOnSelected, type WorksOnMode } from "../WorksOnGrid";
import { Switch } from "../SettingsPrimitives";
import { KeepDesktopRunning } from "./KeepDesktopRunning";
import { ProposalStatus } from "./ProposalStatus";
import { ToolGroupsCard } from "./ToolGroupsCard";
import { ToolSelectionCard } from "./ToolSelectionCard";
import { BotApiCard } from "./BotApiCard";
import { useCloudPlan } from "../ProIntroduction";
import { xResearchAction } from "@/lib/cloud-plan";
import { useOwnerOrAdmin } from "@/lib/use-owner-or-admin";
import { inputCls } from "./field";
import { openKeySettings } from "../keys/key-focus";
import type { useBotSettingsDerived } from "./useBotSettingsDerived";
import { sameFields, useStoreDispatch, useStoreSelector } from "@/state/store-select";
import { isPlaceId } from "@/lib/place-chat";

/**
 * Claude keeps sessions per project folder, so the server pins each task's folder on its first turn. PATCHed directly,
 * not via updateBot: the server validates the path, and a rejected folder must not stick in local state.
 */
export function useWorkingFolder(bot: Pick<Bot, "id" | "cwd">) {
  const { request: api } = useBotEditor();
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  // A bot of another place works in a folder on its place's own disk: it is typed, never picked from this computer's.
  const canPick = Boolean(window.ogb?.pickFolder) && !isPlaceId(bot.id);

  const save = async (cwd: string | null) => {
    setSaving(true);
    setError(null);
    try {
      await api(`/api/bots/${bot.id}`, { method: "PATCH", body: JSON.stringify({ cwd }) });
      setDraft(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };
  const pick = async () => {
    const chosen = await window.ogb?.pickFolder?.(bot.cwd);
    if (chosen) void save(chosen);
  };
  return { draft, setDraft, error, saving, canPick, save, pick };
}

export function WorkingFolder({ bot }: { bot: Bot }) {
  const { capabilities } = useDesktopCapabilities();
  const home = capabilities.host.homeDir;
  const { draft, setDraft, error, saving, canPick, save, pick } = useWorkingFolder(bot);
  const task = bot.tasks?.find((t) => t.threadId === bot.threadId);
  const pinned = task?.cwd;
  const pinnedElsewhere = pinned !== undefined && (pinned ?? undefined) !== bot.cwd && !isOwnThreadFolder(pinned, bot.id, bot.threadId);

  return (
    <div className="rounded-xl bg-card p-4">
      <div className="text-[15px] font-medium text-ink">{t("botAccess.folder.title")}</div>
      <div className="mt-0.5 text-[13px] text-ink-secondary">{t("botAccess.folder.description")}</div>
      <ProposalStatus bot={bot} kind="chief" />
      {canPick ? (
        <div className="mt-3 flex items-center gap-2">
          <div className="min-w-0 flex-1 truncate rounded-lg border border-hairline/40 bg-inset px-3 py-2 font-mono text-[13px] text-ink" title={bot.cwd}>
            {bot.cwd ? shortPath(bot.cwd, home) : <span className="text-ink-secondary">{t("botAccess.folder.private")}</span>}
          </div>
          <button onClick={() => void pick()} disabled={saving} className="flex shrink-0 items-center gap-1.5 rounded-lg bg-control px-3 py-2 text-[13px] text-ink hover:bg-raised-hover disabled:opacity-50">
            <FolderOpen size={14} /> {t("botAccess.folder.choose")}
          </button>
          {bot.cwd && (
            <button onClick={() => void save(null)} disabled={saving} className="shrink-0 rounded-lg px-2 py-2 text-[13px] text-ink-secondary hover:text-ink disabled:opacity-50">
              {t("botAccess.folder.clear")}
            </button>
          )}
        </div>
      ) : (
        <form
          className="mt-3 flex items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void save((draft ?? bot.cwd ?? "").trim() || null);
          }}
        >
          <input
            className={cn(inputCls, "font-mono text-[13px]")}
            aria-label={t("botAccess.folder.title")}
            placeholder={t("botAccess.folder.placeholder")}
            value={draft ?? bot.cwd ?? ""}
            onChange={(e) => setDraft(e.target.value)}
          />
          <button type="submit" disabled={saving || draft === null} className="shrink-0 rounded-lg bg-control px-3 py-2 text-[13px] text-ink hover:bg-raised-hover disabled:opacity-50">
            {t("botAccess.folder.save")}
          </button>
        </form>
      )}
      {error && <div className="mt-2 text-[12px] text-danger">{error}</div>}
      {pinnedElsewhere && (
        <div className="mt-2 text-[12px] text-ink-secondary">
          {t("botAccess.folder.pinned", { path: pinned ? shortPath(pinned, home) : t("botAccess.folder.home") })}
        </div>
      )}
    </div>
  );
}

/**
 * Absent list = all enabled; the first flip writes an explicit list so servers added later never silently reach this
 * bot.
 */
/** Research through treg (the X tools and the general research tools): on for every bot whenever this server holds a
 * treg key or a Cloud plan's research credential, and switchable off per bot. */
function ResearchCard({ bot, patch }: { bot: Bot; patch: (patch: { xResearch: boolean }) => void }) {
  const state = useStoreSelector((s) => ({ config: s.config }), sameFields), dispatch = useStoreDispatch();
  const connecting = xResearchAction(useCloudPlan()?.view ?? null) === "connecting" && state.config?.xResearch?.unavailable !== true;
  const ownKey = state.config?.treg?.configured === true, included = state.config?.xResearch?.included === true;
  const available = ownKey || included;
  const on = bot.xResearch !== false;
  const line = !available ? t(connecting ? "research.connecting" : "research.addKey")
    : !on ? t("research.off") : t(ownKey ? "research.ownOn" : "research.planOn");
  return (
    <div className="flex items-center justify-between gap-4 rounded-xl bg-card p-4" data-testid="access-x-research">
      <div>
        <div className="text-[15px] font-medium text-ink">{t("research.title")}</div>
        <div className="mt-0.5 text-[13px] text-ink-secondary">{line}</div>
        {!available && !connecting && (
          <button type="button" className="ui-button mt-2" onClick={() => dispatch(openKeySettings("treg"))}>
            {t("research.openKeys")}
          </button>
        )}
      </div>
      <Switch
        checked={available && on}
        aria-label={t("research.switch")}
        disabled={!available}
        onClick={() => patch({ xResearch: !on })}
        className="disabled:cursor-not-allowed"
      />
    </div>
  );
}

/** On a Team Cloud: whether this bot may add and change the team's shared files, from any chat (an admin's to set). */
function TeamFilesCard({ bot, patch }: { bot: Bot; patch: (patch: { teamFilesEdit: boolean }) => void }) {
  const admin = useOwnerOrAdmin();
  const on = bot.teamFilesEdit === true;
  return (
    <div className="flex items-center justify-between gap-4 rounded-xl bg-card p-4" data-testid="access-team-files">
      <div>
        <div className="text-[15px] font-medium text-ink">{t("botAccess.teamFiles.title")}</div>
        <div className="mt-0.5 text-[13px] text-ink-secondary">{t(on ? "botAccess.teamFiles.on" : "botAccess.teamFiles.off")}</div>
        {!admin && <div className="mt-0.5 text-[12px] text-ink-secondary">{t("botAccess.teamFiles.adminsOnly")}</div>}
      </div>
      <Switch
        checked={on}
        aria-label={t("botAccess.teamFiles.title")}
        disabled={!admin}
        onClick={() => patch({ teamFilesEdit: !on })}
        className="disabled:cursor-not-allowed"
      />
    </div>
  );
}

function RecordStepsRow({ on, browserOn, myChrome, onChange }: { on: boolean; browserOn: boolean; myChrome: boolean; onChange: (on: boolean) => void }) {
  return (
    <div className="mt-3 flex items-center justify-between gap-4 border-t border-hairline/40 pt-3">
      <div>
        <div className="text-[14px] font-medium text-ink">{t("botAccess.recordSteps.title")}</div>
        <div className="mt-0.5 text-[13px] text-ink-secondary">
          {!browserOn ? t("botAccess.recordSteps.needsBrowser") : on ? t("botAccess.recordSteps.on") : t("botAccess.recordSteps.off")}
          {browserOn && on && myChrome ? ` ${t("botAccess.recordSteps.myChrome")}` : ""}
        </div>
      </div>
      <Switch
        checked={on && browserOn}
        aria-label={t("botAccess.recordSteps.title")}
        disabled={!browserOn}
        onClick={() => onChange(!on)}
        className="disabled:cursor-not-allowed"
      />
    </div>
  );
}

export function cloudPreferenceShown(bot: Pick<Bot, "computer">, config: { cloudHome?: boolean } | null | undefined): boolean {
  return (!bot.computer || bot.computer === "cloud") && !config?.cloudHome;
}

export function CloudPreference({ bot, patch }: { bot: Bot; patch: ReturnType<typeof useBotSettingsDerived>["patch"] }) {
  const state = useStoreSelector((s) => ({ config: s.config }), sameFields);
  const { draft } = useBotEditor();
  if (!cloudPreferenceShown(bot, state.config)) return null;
  return (
    <>
      {!bot.computer && !draft && (
        <div className="mt-3 rounded-lg bg-inset px-3 py-2.5 text-[12px] leading-relaxed text-ink-secondary">
          <span className="font-medium text-ink">{t("botAccess.cloud.autoTitle")}</span>{" "}
          {t("botAccess.cloud.autoDescription")}
        </div>
      )}
      <CloudBackendPicker
        value={bot.cloudBackend ?? "box"}
        onChange={(backend) => patch({ cloudBackend: backend })}
      />
      {/* A saved bot only: a new bot starts on the default server, and new-bot defaults never name one. */}
      {bot.cloudBackend === "vps" && !draft && <VpsAliasField bot={bot} />}
      {!bot.computer && bot.cloudBackend === "vps" && (
        <div className="mt-3 flex items-center justify-between gap-4 rounded-lg bg-inset px-3 py-2.5">
          <div className="min-w-0">
            <div className="text-[13px] text-ink">{t("botAccess.cloud.startVps")}</div>
            <div className="mt-0.5 text-[12px] text-ink-secondary">
              {t("botAccess.cloud.startVpsDescription")}
            </div>
          </div>
          <Switch
            checked={Boolean(bot.autoStartVps)}
            aria-label={t("botAccess.cloud.startVps")}
            onClick={() => patch({ autoStartVps: !bot.autoStartVps })}
          />
        </div>
      )}
    </>
  );
}

function DraftWorksOn({ bot, patch, seat }: { bot: Bot; patch: ReturnType<typeof useBotSettingsDerived>["patch"]; seat: PlaceSeat }) {
  const state = useStoreSelector((s) => ({ config: s.config, instances: s.instances }), sameFields);
  const { capabilities } = useDesktopCapabilities();
  const providerSupportsLocal = instanceSupportsLocalComputer(state.instances, bot);
  const localReason = localComputerDisabledReason({ capabilities, providerSupportsLocal });
  const named = { ...bot, name: bot.name || t("sidebar.newBotSimple") };
  const options = worksOnChoices(state.config, capabilities).map(([mode, labelKey, descriptionKey, Icon]) => {
    const view = placeViewFor(placeFacts({
      bot: named, place: mode ?? "auto", seat, config: state.config, instances: state.instances,
      local: {
        ready: localComputerSelectable({ capabilities, providerSupportsLocal }),
        reason: localReason ?? t("computer.unavailableLocal"),
      },
    }));
    const managedBy = placeManagedBy(mode, bot.cloudBackend, state.config?.managedPolicy);
    return {
      mode, labelKey, descriptionKey, Icon, view, managedBy,
      selected: worksOnSelected(mode, bot.computer, capabilities),
      disabled: Boolean(managedBy) || placeBlocked(view),
      issue: !managedBy && placeHasIssue(view),
      note: placeHasIssue(view) ? view.line : mode === "local" ? localReason ?? undefined : undefined,
    };
  });
  const choose = (mode: WorksOnMode) => patch(mode === "browser" ? { computer: mode, browser: true } : { computer: mode });
  return <>
    <div className="text-[15px] font-medium text-ink">{t("computer.worksOn")}</div>
    <p className="mt-1 text-[12px] leading-5 text-ink-secondary">{t(worksOnHintKey(state.config, capabilities))}</p>
    <WorksOnGrid options={options} onSelect={choose} />
  </>;
}

export type AccessPart = "worksOn" | "folder" | "xResearch" | "teamFiles" | "tools" | "browser" | "webhooks" | "always";

export function AccessSection({
  bot,
  derived,
  parts,
}: {
  bot: Bot;
  derived: ReturnType<typeof useBotSettingsDerived>;
  parts?: readonly AccessPart[];
}) {
  const { draft } = useBotEditor();
  const state = useStoreSelector((s) => ({ config: s.config, instances: s.instances, webhooks: s.webhooks }), sameFields), dispatch = useStoreDispatch();
  const {
    patch,
    canUseBrowser,
    desktopBrowser,
    browserBlockedOnWindows,
    browserFeature,
    browserAllowed,
    browserEnabled,
  } = derived;
  const browserInstallable = state.config?.browserEngine?.installable === true;
  const { capabilities } = useDesktopCapabilities();
  const placeSeat = usePlaceSeat(state.config, capabilities);
  const worksOn = placeViewFor(placeFacts({
    bot, place: bot.computer ?? "auto", seat: placeSeat, config: state.config, instances: state.instances,
  }));

  const webhooks = state.webhooks.filter((webhook) => webhook.botId === bot.id);
  const alwaysAllow = bot.alwaysAllow ?? [];
  const shows = (part: AccessPart) => !parts || parts.includes(part);

  return (
    <div className="flex flex-col gap-4">
      {shows("worksOn") && <div className="rounded-xl bg-card p-4" data-testid="access-works-on">
        {draft ? <DraftWorksOn bot={bot} patch={patch} seat={placeSeat} /> : <>
          <div className="text-[15px] font-medium text-ink">{t("access.worksOn", { name: bot.name, short: worksOn.short })}</div>
          <ProposalStatus bot={bot} kind="owner" />
          <button
            type="button"
            onClick={() => {
              dispatch({ type: "toggleSettings", open: false });
              dispatch({ type: "toggleComputer", open: true });
            }}
            className="mt-3 rounded-lg bg-control px-3 py-1.5 text-[13px] text-ink hover:bg-raised-hover"
          >
            {t("place.action.openComputerPanel")}
          </button>
        </>}
        <CloudPreference bot={bot} patch={patch} />
        <KeepDesktopRunning bot={bot} patch={patch} />
      </div>}

      {shows("folder") && <WorkingFolder bot={bot} />}

      {!draft && shows("tools") && <ToolGroupsCard bot={bot} patch={patch} />}
      {shows("tools") && <ToolSelectionCard key={bot.id} bot={bot} engineKind={derived.engine?.driverKind} />}

      {shows("browser") && <div className="rounded-xl bg-card p-4">
        <div className="flex items-center justify-between gap-4">
          <div>
            <div className="text-[15px] font-medium text-ink">{t("botAccess.browser.title")}</div>
            <div className="mt-0.5 text-[13px] text-ink-secondary">
              {!desktopBrowser
                ? browserBlockedOnWindows && !browserInstallable
                  ? t("botAccess.browser.windowsUnavailable")
                  : browserUnavailableReason(state.config)
                : !browserFeature
                  ? t("botAccess.browser.disabledInSettings")
                  : !canUseBrowser
                    ? t("botAccess.browser.modelUnsupported")
                    : bot.computer === "off"
                      ? t("botAccess.browser.off")
                      : browserEnabled
                        ? t("botAccess.browser.enabled")
                        : t("botAccess.browser.disabled")}
            </div>
            <ProposalStatus bot={bot} kind="owner" />
          </div>
          <Switch
            checked={browserEnabled && bot.computer !== "off"}
            aria-label={t("botAccess.browser.allow")}
            disabled={
              bot.computer === "off" ||
              (!browserEnabled && ((!desktopBrowser && !browserInstallable) || !browserFeature || !canUseBrowser))
            }
            onClick={() => patch({ browser: !browserAllowed })}
            title={bot.computer === "off" ? t("botAccess.browser.offShort") : undefined}
            className="disabled:cursor-not-allowed"
          />
        </div>
        {!draft && (
          <RecordStepsRow
            on={bot.recordBrowserSteps === true}
            browserOn={browserEnabled && bot.computer !== "off"}
            myChrome={state.config?.browserEngine?.myChrome === true && (state.config?.browserProfiles ?? []).some((profile) => profile.id === bot.browserProfile && profile.browser === "chrome")}
            onChange={(recordBrowserSteps) => patch({ recordBrowserSteps })}
          />
        )}
      </div>}

      {!draft && shows("xResearch") && <ResearchCard bot={bot} patch={patch} />}

      {!draft && shows("teamFiles") && state.config?.team && <TeamFilesCard bot={bot} patch={patch} />}

      {!draft && shows("webhooks") && <BotApiCard bot={bot} />}

      {!draft && shows("webhooks") && <div className="rounded-xl bg-card p-4">
        <div className="text-[15px] font-medium text-ink">{t("botAccess.webhooks.title")}</div>
        <div className="mt-0.5 text-[13px] text-ink-secondary">{t("botAccess.webhooks.description")}</div>
        <ProposalStatus bot={bot} kind="owner" />
        {webhooks.length === 0 ? (
          <div className="mt-3 rounded-lg bg-inset px-3 py-2 text-[12px] text-ink-secondary">{t("botAccess.webhooks.empty")}</div>
        ) : (
          <div className="mt-3 divide-y divide-hairline/40 overflow-hidden rounded-lg border border-hairline/40">
            {webhooks.map((webhook) => (
              <div key={webhook.id} className="flex items-center justify-between gap-3 px-3 py-2">
                <span className="min-w-0 flex-1 truncate text-[13px] text-ink">{webhook.name}</span>
                <span
                  className={cn(
                    "shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium",
                    webhook.enabled ? "bg-accent/15 text-accent-text" : "bg-control text-ink-secondary",
                  )}
                >
                  {webhook.enabled ? t("botAccess.webhooks.active") : t("botAccess.webhooks.paused")}
                </span>
                <span className="shrink-0 text-[12px] tabular-nums text-ink-secondary">
                  {t("botAccess.webhooks.deliveries", { count: webhook.deliveryCount })}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>}

      {!draft && shows("always") && <div className="rounded-xl bg-card p-4">
        <div className="text-[15px] font-medium text-ink">{t("botAccess.always.title")}</div>
        <div className="mt-0.5 text-[13px] text-ink-secondary">{t("botAccess.always.description")}</div>
        <ProposalStatus bot={bot} kind="owner" />
        {alwaysAllow.length === 0 ? (
          <div className="mt-3 rounded-lg bg-inset px-3 py-2 text-[12px] text-ink-secondary">{t("botAccess.always.empty")}</div>
        ) : (
          <div className="mt-3 divide-y divide-hairline/40 overflow-hidden rounded-lg border border-hairline/40">
            {alwaysAllow.map((entry) => (
              <div key={entry} className="flex items-center justify-between gap-3 px-3 py-2">
                <span className="min-w-0 flex-1 truncate font-mono text-[13px] text-ink">{entry}</span>
                <button
                  type="button"
                  aria-label={t("botAccess.always.remove", { entry })}
                  onClick={() => patch({ alwaysAllow: alwaysAllow.filter((key) => key !== entry) })}
                  className="shrink-0 rounded-md px-2 py-1 text-[12px] text-ink-secondary hover:bg-danger/10 hover:text-danger"
                >
                  {t("botAccess.always.removeButton")}
                </button>
              </div>
            ))}
          </div>
        )}
      </div>}

    </div>
  );
}
