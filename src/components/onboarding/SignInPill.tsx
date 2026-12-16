import { useState } from "react";
import { useStoreActions } from "@/state/store-select";
import { LoaderCircle } from "lucide-react";
import { engineReady } from "@/components/EngineLibrary";
import { needsSignIn } from "@/components/EngineSetup";
import type { ConnectAiPlace } from "@/lib/analytics-allowlist";
import { connectAiStep, useConnectAiPlace, useConnectAiSteps } from "@/lib/connect-ai-events";
import { t } from "@/lib/i18n";
import { plainSignIn } from "@/lib/onboarding";
import { api, type InstanceInfo } from "@/state/store";

export const PILL = "ui-button ui-button-pill ui-button-lg ui-button-primary w-[288px] max-w-full";
const QUIET_PILL = "ui-button ui-button-pill ui-button-lg w-[288px] max-w-full";

/** How the first screen's pill connects `instance`: in place for an install the app does itself, else through the
 * Connect an AI dialog, which shows the terminal sign-in. */
export function pillWay(instance: InstanceInfo | undefined): "install" | "dialog" {
  return instance && plainSignIn(instance) && !needsSignIn(instance) ? "install" : "dialog";
}

/** One AI installed from the first screen's pill. A finished install refreshes the AIs, where the welcome's test message
 * takes over. `place` names the first-run flow for usage analytics. */
export function useSignInPill(instance: InstanceInfo | undefined, place: ConnectAiPlace | null = null) {
  const { refreshInstances, refreshModels } = useStoreActions();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const id = instance?.instanceId ?? "";

  const install = async () => {
    setBusy(true);
    setError(null);
    if (place) connectAiStep("sign_in_started", place, { driverKind: instance?.driverKind ?? "" });
    try {
      await api(`/api/instances/${encodeURIComponent(id)}/install`, { method: "POST" });
      try { await refreshInstances(); } catch {}
      try { await refreshModels(id); } catch {}
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };

  return { busy, error, install };
}

type PillState = ReturnType<typeof useSignInPill>;

/** The first screen's 288×36 slot while an AI is still to connect. A `quiet` pill is one of the choices under the first. */
export function SignInPill({ pill, instance, name = instance?.displayName ?? "", quiet = false, waiting, onDialog, onPick }: {
  pill: PillState;
  instance: InstanceInfo | undefined;
  name?: string;
  quiet?: boolean;
  /** The test message after an install is under way: the pill waits with it. */
  waiting: boolean;
  onDialog: () => void;
  /** The person picked this AI. */
  onPick?: () => void;
}) {
  const step = useConnectAiSteps(useConnectAiPlace());
  const look = quiet ? QUIET_PILL : PILL;
  if (waiting || pill.busy) {
    return (
      <button type="button" data-sign-in="waiting" className={look} aria-disabled>
        <LoaderCircle size={14} aria-hidden="true" className="shrink-0 animate-spin" />
        {t("onboarding.meet.waiting", { name })}
      </button>
    );
  }
  const action = instance && engineReady(instance) ? "use" : pillWay(instance);
  const label = action === "install" ? t("onboarding.meet.install", { name })
    : instance ? t("onboarding.meet.connectNamed", { name }) : t("onboarding.meet.connectAi");
  return (
    <button type="button" data-primary={quiet ? undefined : ""} data-sign-in={action} className={look}
      onClick={() => {
        step("chosen", { driverKind: instance?.driverKind ?? "" });
        onPick?.();
        if (action === "install") void pill.install();
        else if (action === "dialog") onDialog();
      }}>
      {label}
    </button>
  );
}
