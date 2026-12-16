import type { useCloudPlan } from "../ProIntroduction";

/** Whether this page may offer a Cloud. Cloud offers are removed from this build, so never. `plan`: the caller's
 * useCloudPlan(), kept so callers stay unchanged. */
export function useCloudOffered(_plan: ReturnType<typeof useCloudPlan>): boolean {
  return false;
}
