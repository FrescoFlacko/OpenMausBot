import { useEffect, useState } from "react";
import { useStoreDispatch } from "@/state/store-select";

import type { CloudAccountState } from "../../shared/runtime/cloud-account.d.mts";

import { cloudPlanView, type CloudPlanView } from "@/lib/cloud-plan";

import { t } from "@/lib/i18n";
import { SettingsLinkRow } from "./SettingsPrimitives";

export function useCloudPlan(): { view: CloudPlanView; account: CloudAccountState | null } | null {
  const bridge = window.ogb?.remoteClient?.active ? undefined : window.ogb?.cloudAccount;
  const [account, setAccount] = useState<CloudAccountState | null>(null);
  useEffect(() => {
    if (!bridge) return;
    let active = true, updated = false;
    const unsubscribe = bridge.onState(next => { updated = true; if (active) setAccount(next); });
    void bridge.state().then(next => { if (active && !updated) setAccount(next); }).catch(() => {});
    return () => { active = false; unsubscribe(); };
  }, [bridge]);
  return bridge ? { view: cloudPlanView(account), account } : null;
}

/** Plan & billing's own row for the plans on offer. */
export function ProCompareRow() {
  const dispatch = useStoreDispatch();
  return <SettingsLinkRow title={t("pro.seePlans")} onClick={() => dispatch({ type: "openCloudAdd", source: "app_settings" })} data={{ "data-plan-compare": "" }} />;
}
