import { useCallback } from "react";
import { closeInbox } from "@/state/inbox";
import { openExternalLink } from "./app-links";

const SIDE_PANELS = ["toggleSettings", "toggleInspector", "toggleActivity", "toggleNotifications"] as const;

type SidePanelDispatch = (action: { type: (typeof SIDE_PANELS)[number]; open: false }) => void;

/** Closes every panel on the chat's right side (bot settings, inspector, activity, notifications, inbox), so a
 * preview can take that side: the one rule every preview shares. */
export function closeSidePanels(dispatch: SidePanelDispatch): void {
  for (const type of SIDE_PANELS) dispatch({ type, open: false });
  closeInbox();
}

/** Opens a link outside the chat. It never sends a message, starts a turn or opens a chat. */
export function usePageOpener(): (url: string) => void {
  return useCallback((url: string) => {
    void openExternalLink(url).catch(() => {});
  }, []);
}
