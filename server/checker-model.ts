import { freeFallback } from "../shared/ai-ranking.ts";
import type { ModelSelection } from "./contracts.ts";
import { readyToRun, selectDefaultModelSelection, type DefaultSelectionContext, type SelectableInstance } from "./default-model-selection.ts";

/** The model a bot that checks other bots' work starts on: the best ready AI of another provider than `current`'s, since a
 * model rarely catches its own mistakes, else the best ready one of the same provider. Null when none is ready; free backup
 * models never count. */
export function otherProviderSelection(
  instances: readonly SelectableInstance[],
  current: ModelSelection,
  context: DefaultSelectionContext = {},
): ModelSelection | null {
  const own = instances.find((instance) => instance.instanceId === current.instanceId)?.driverKind;
  const ready = instances.filter((instance) => !freeFallback(instance) && readyToRun(instance, context));
  const others = ready.filter((instance) => instance.driverKind !== own);
  const pick = selectDefaultModelSelection(others.length ? others : ready, undefined, context);
  return pick.instanceId && pick.model ? pick : null;
}
