import { useState } from "react";
import { t } from "@/lib/i18n";
import { AdminOnly } from "../../AdminOnly";
import { AutomaticRecoverySettings } from "../../AutomaticRecoverySettings";
import { ContinueAfterLimitSetting } from "../../ContinueAfterLimitSetting";
import { DecisionModelSettings } from "../../DecisionModelSettings";
import { EnginesSettings } from "../../EnginesSettings";
import { ImageGenerationSettings } from "../../ImageGenerationSettings";
import { SettingsGroup } from "../../SettingsPrimitives";
import { VideoGenerationSettings } from "../../VideoGenerationSettings";
import { AdvancedSection } from "../AdvancedSection";

export function AiPage() {
  const [more, setMore] = useState(false);
  return <>
    <AdminOnly>
      <div data-settings-block="providers" className="flex scroll-mt-4 flex-col gap-6">
        <EnginesSettings simple more={{ id: "ai-more", open: more, onToggle: () => setMore((open) => !open) }} />
      </div>
      <AdvancedSection anchor="backup-model"><SettingsGroup label={t("settings.ai.backupModel")} block="backup-model"><AutomaticRecoverySettings /></SettingsGroup><SettingsGroup label={t("settings.continueAfterLimit.group")} block="continue-after-limit"><ContinueAfterLimitSetting /></SettingsGroup></AdvancedSection>
      <AdvancedSection anchor="routing"><DecisionModelSettings /></AdvancedSection>
      <AdvancedSection anchor="images"><ImageGenerationSettings /></AdvancedSection>
      <AdvancedSection anchor="videos"><VideoGenerationSettings /></AdvancedSection>
    </AdminOnly>
  </>;
}
