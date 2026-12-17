import { t } from "@/lib/i18n";
import { useStoreSelector } from "@/state/store-select";
import { BotSandboxRow } from "../../BotSandboxRow";
import { CustomDomainSettings } from "../../CustomDomainSettings";
import { DefaultBotSidebarRow } from "../../DefaultBotControls";
import { engineReady } from "../../EngineLibrary";
import { LicenceCard } from "../../LicenceCard";
import { PlaceLookRows } from "../../PlaceLookCard";
import { ServerUpdateRow } from "../../ServerUpdateRow";
import { SettingsGroup, SettingsLinkRow, SettingsRows } from "../../SettingsPrimitives";
import { AdvancedSection } from "../AdvancedSection";
import { versionLine } from "../settings-context";
import { useSettingsShell } from "../settings-shell";

export function OverviewPage() {
  const { ctx, place, go } = useSettingsShell();
  const sandboxShown = useStoreSelector((state) => Boolean(state.config?.botSandbox));
  const engines = useStoreSelector((state) => state.instances.filter(engineReady).length);
  return <>
    {place.kind === "server" && !ctx.client && !window.ogb?.updater && <SettingsGroup label={t("settings.updates.title")} block="version"><SettingsRows><ServerUpdateRow title={versionLine()} />{ctx.admin && <BotSandboxRow />}</SettingsRows></SettingsGroup>}
    {/* Where this app updates itself the Updates group is not shown; an admin still sees the bots' sandbox. */}
    {place.kind === "server" && !ctx.client && window.ogb?.updater && ctx.admin && sandboxShown && <SettingsGroup label={t("settings.updates.title")} block="version"><SettingsRows><BotSandboxRow /></SettingsRows></SettingsGroup>}
    {place.kind === "server" && !ctx.client && ctx.admin && <LicenceCard enabled />}
    <SettingsGroup label={t("settings.overview.glance")} block="glance">
      <SettingsRows>
        {!ctx.client && <SettingsLinkRow title={t("settings.group.ai")} onClick={() => go("ai", "providers")} data={{ "data-glance": "ai" }}
          value={ctx.admin ? engines > 0 ? t("settings.glance.aiReady", { count: engines }) : t("settings.glance.aiStart") : t("settings.glance.aiAdmin")} />}
      </SettingsRows>
    </SettingsGroup>
    <SettingsGroup label={t("settings.overview.sidebar")} block="sidebar">
      <SettingsRows><PlaceLookRows /><DefaultBotSidebarRow simple /></SettingsRows>
    </SettingsGroup>
    {/* Address: a self-hosted server's own web address, Advanced only. */}
    {place.kind === "server" && !ctx.client && <AdvancedSection anchor="address"><CustomDomainSettings /></AdvancedSection>}
  </>;
}

