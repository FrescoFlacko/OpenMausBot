import { t } from "@/lib/i18n";
import { localDesktopPage } from "./onboarding/WelcomeGate";

/** Where scheduled routines run: on this computer while it is awake, or on the server this page is drawn from. */
export function RoutineScheduleNote() {
  const local = localDesktopPage() && window.ogb?.remoteClient?.active !== true;
  return <p data-routine-schedule-note={local ? "local" : "server"} className="text-[11px] leading-relaxed text-ink-secondary">
    {t(local ? "routines.scheduleNote.local" : "routines.scheduleNote.server")}
  </p>;
}
