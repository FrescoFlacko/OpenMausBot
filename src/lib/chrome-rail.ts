import { useEffect, useRef, type RefObject } from "react";
import type { TabsRoom } from "../../shared/runtime/chrome-rail.d.mts";

const bridge = () => (typeof window === "undefined" ? undefined : window.ogb?.rail);

/** Whether this app can put the places as tabs in this page's top bar: an older app keeps the rail at the window's edge. */
export const railTabsSupported = (): boolean => typeof bridge()?.tabs === "function";

/** The element this page leaves empty in its top bar for the places' tabs: main hears where it is, again whenever it
 * resizes, and that there is none while `on` is false or once it goes. */
export function useTabsRoom(on: boolean): RefObject<HTMLDivElement | null> {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const tell = bridge()?.tabs;
    if (!tell) return;
    const say = (room: TabsRoom | null) => void tell(room).catch(() => {});
    const room = ref.current;
    if (!on || !room) { say(null); return; }
    const measure = () => { const box = room.getBoundingClientRect(); say({ x: box.left, width: box.width, height: box.height }); };
    measure();
    const watch = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    watch?.observe(room);
    window.addEventListener("resize", measure);
    return () => { watch?.disconnect(); window.removeEventListener("resize", measure); say(null); };
  }, [on]);
  return ref;
}

/** Whether the page beside the rail draws the window's frame, and how tall its top bar is: main puts the traffic lights
 * in that bar, or back where the window keeps them without it. */
export function sayFrameDrawn(drawn = true, height?: number): void {
  void bridge()?.drawsFrame?.(drawn, height)?.catch(() => {});
}
