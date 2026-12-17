// A place's header in the sidebar's list of every place (src/lib/place-list.ts): its dot and name, a fold and a ＋ that
// makes a bot there; under it, one line while the place is not answering, which opens what fixes it where something does.
import { ChevronDown, ChevronRight, Plus } from "lucide-react";
import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import type { PlaceHealthLine } from "@/lib/place-list";

/** Reachable: a quiet filled dot (green stays a bot's "working"). Not answering: a hollow ring, never an alarm colour.
 * On its way back: the same dot, pulsing. */
function PlaceDot({ dot }: { dot: PlaceHealthLine["dot"] }) {
  return <span aria-hidden="true" data-place-dot={dot} className={cn("size-1.5 shrink-0 rounded-full",
    dot === "off" ? "border border-ink-tertiary" : cn("bg-ink-tertiary", dot === "pulse" && "animate-pulse motion-reduce:animate-none"))} />;
}

const ACTION = "flex size-6 shrink-0 items-center justify-center rounded-[6px] text-ink-tertiary opacity-0 transition-opacity hover:bg-raised hover:text-ink focus-visible:opacity-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus group-hover/section:opacity-100 group-focus-within/section:opacity-100 aria-expanded:bg-raised aria-expanded:text-ink aria-expanded:opacity-100 touch:opacity-100";

export interface PlaceGroupHeaderProps {
  /** The place's key in the list. */
  place: string;
  name: string;
  health: PlaceHealthLine;
  /** How many bots it lists, said beside its name while it is folded. */
  count: number;
  collapsed: boolean;
  onToggle?: () => void;
  simple: boolean;
  /** Makes a bot there; none while the place can't take one. */
  onNewBot?: () => void;
  /** What its health line does when chosen; none for a line that only says. */
  onAct?: () => void;
  first: boolean;
}

export function PlaceGroupHeader({ place, name, health, count, collapsed, onToggle, simple, onNewBot, onAct, first }: PlaceGroupHeaderProps) {
  const Chevron = collapsed ? ChevronRight : ChevronDown;
  const title = health.line ? `${name}: ${health.line}` : name;
  const label = <>
    <PlaceDot dot={health.dot} />
    <span className="min-w-0 truncate text-[13px] leading-[18px] text-ink-secondary" dir="auto">{name}</span>
    {collapsed && <span data-place-count="" className="shrink-0 text-[12px] leading-4 tabular-nums text-ink-tertiary">{count}</span>}
    {onToggle && <Chevron size={12} aria-hidden="true" className={cn("shrink-0 text-ink-secondary rtl:-scale-x-100", simple && "opacity-0 transition-opacity group-hover/section:opacity-100 group-focus-within/section:opacity-100 touch:opacity-100")} />}
  </>;
  const line = "min-w-0 text-[12px] leading-4 text-ink-tertiary";
  return (
    <div data-place-header={place} data-place-state={health.dot} className={cn("flex flex-col", !first && (simple ? "mt-2" : "pt-3"))}>
      <div className={cn("group/section flex items-center", simple ? "h-[30px] gap-1.5 rounded-[6px] px-2 pb-1.5 pt-2 hover:bg-raised/50" : "gap-1 rounded-md px-2 pb-1")}>
        {onToggle ? <button type="button" aria-expanded={!collapsed} onClick={onToggle} title={title} aria-label={t(collapsed ? "sidebar.section.expand" : "sidebar.section.collapse", { name: title })}
          className={cn("flex min-w-0 flex-1 items-center gap-1.5 text-start focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus", simple ? "rounded" : "rounded-md px-1 py-0.5 hover:bg-raised/50")}>{label}</button>
          : <div title={title} className={cn("flex min-w-0 flex-1 items-center gap-1.5", !simple && "px-1 py-0.5")}>{label}</div>}
        {onNewBot && <button type="button" data-place-new-bot="" aria-label={t("places.newBotOn", { name })} title={t("places.newBotOn", { name })} onClick={onNewBot} className={ACTION}>
          <Plus size={14} aria-hidden="true" />
        </button>}
      </div>
      {health.line && (onAct
        ? <button type="button" data-place-health="" onClick={onAct} className={cn(line, "mx-2 mb-1 rounded-[6px] py-0.5 text-start hover:text-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus", simple ? "ps-3" : "ps-4")}>{health.line}</button>
        : <p role="status" data-place-health="" className={cn(line, "mx-2 mb-1 py-0.5", simple ? "ps-3" : "ps-4")}>{health.line}</p>)}
    </div>
  );
}
