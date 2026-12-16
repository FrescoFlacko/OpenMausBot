// Product analytics are removed: nothing in this module sends, loads or stores events anywhere.
// The exports keep their signatures so callers stay unchanged; every send is a no-op.
import { onUsageDataChange, setLocalUsageChoice, usageDataOn } from "./usage-data";

export { analyticsOnboardingPassed, remoteIconsAllowed, serverPrivacyArrived, settleAnalyticsChoice, usageDataForcedBy } from "./usage-data";
/** The page's "share usage data and fetch website icons" switch; only website icons still read it. */
export const analyticsEnabled = usageDataOn;
export const onAnalyticsChange = onUsageDataChange;

export type OptAction = "init" | "opt-in" | "opt-out" | "none";
export function optAction(enabled: boolean, running: boolean): OptAction {
  if (!enabled) return running ? "opt-out" : "none";
  return running ? "opt-in" : "init";
}

export function setAnalyticsEnabled(enabled: boolean) {
  void setLocalUsageChoice(enabled);
}

export function initAnalytics(): Promise<void> {
  return Promise.resolve();
}

/** A captured event's shape, kept for the location filter below. */
export interface CaptureResult {
  properties?: Record<string, unknown> & { $set?: Record<string, unknown>; $set_once?: Record<string, unknown> };
  $set?: Record<string, unknown>;
  $set_once?: Record<string, unknown>;
}

const LOCATION = new Set([
  "current_url", "url", "host", "pathname", "prev_pageview_pathname", "referrer", "referring_domain", "search_engine",
  "ph_keyword", "gad_source", "mc_cid", "gclid", "gclsrc", "dclid", "gbraid", "wbraid", "fbclid", "msclkid", "twclid",
  "li_fat_id", "igshid", "ttclid", "rdt_cid", "epik", "qclid", "sccid", "irclid", "_kx",
]);

export function locationProperty(key: string): boolean {
  const base = key.replace(/^\$/, "").replace(/^(?:initial_|session_entry_)/, "");
  return base.startsWith("utm_") || LOCATION.has(base);
}

function dropLocation(record: unknown) {
  if (!record || typeof record !== "object") return;
  for (const key of Object.keys(record)) if (locationProperty(key)) delete (record as Record<string, unknown>)[key];
}

export function withoutLocation<T extends CaptureResult | null>(event: T): T {
  if (!event) return event;
  for (const part of [event.properties, event.$set, event.$set_once, event.properties?.$set, event.properties?.$set_once]) dropLocation(part);
  return event;
}

export function analyticsSurface(): "local" | "server" {
  return globalThis.window?.ogb?.environments ? "local" : "server";
}

export function track(_event: string, _props?: Record<string, unknown>) {}

const GATE_KEY = "omb-email-gate";
export function emailGateDone(): boolean {
  return Boolean(localStorage.getItem(GATE_KEY));
}
export function setEmailGateDone(status: "submitted" | "skipped") {
  localStorage.setItem(GATE_KEY, status);
}
