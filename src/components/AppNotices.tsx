import type { WelcomeViewer } from "@/lib/onboarding";

/**
 * The corner notices used to show ads, sponsor cards, What's New, Cloud offers and remote announcements. All of those
 * are removed from this build, so nothing is drawn here; the props are kept so App.tsx stays unchanged.
 */
export function AppNotices(_props: { quiet?: boolean; viewer?: WelcomeViewer | null; now?: () => number }) {
  return null;
}
