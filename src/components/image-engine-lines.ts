import { signInWithoutPictures } from "../../shared/engine-images";
import { activeLocale, t } from "@/lib/i18n";
import type { InstanceInfo } from "@/state/store";

const listOf = (parts: string[]) => new Intl.ListFormat(activeLocale(), { type: "conjunction" }).format([...new Set(parts)]);

/** The signed-in AIs that make no pictures by themselves, while no picture provider is ready here. */
export function imageEngineLines(instances: readonly InstanceInfo[], providerReady: boolean): string[] {
  const without = providerReady ? [] : instances.filter(signInWithoutPictures).map((instance) => instance.displayName);
  return without.length ? [t("imageGen.engine.none", { names: listOf(without) })] : [];
}
