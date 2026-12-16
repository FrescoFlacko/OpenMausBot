// A widget's chart spec and size, read without drawing it.
import { describe, expect, it } from "vitest";

import { parseWidgetInput, type WidgetNode } from "./widget.ts";
import { widgetChartHeight, widgetChartSpec } from "./widget-chart.ts";
import { WIDGET_SAMPLES } from "./widget-samples.ts";

const data = [
  { day: "Mon", a: 4, b: 1 }, { day: "Tue", a: 6, b: 2 }, { day: "Wed", a: 9, b: 3 }, { day: "Thu", a: 5, b: 0 }, { day: "Fri", a: 2, b: 4 },
];

/** A canonical Chart node, by way of the normaliser a bot's input goes through. */
function chart(props: Record<string, unknown>): WidgetNode {
  const parsed = parseWidgetInput({ type: "Card", children: [{ type: "Chart", xAxis: "day", data, ...props }] });
  if (!parsed.ok) throw new Error(parsed.error);
  return parsed.value.children![0]!;
}

describe("widgetChartSpec", () => {
  it("sizes by height, then aspect ratio, then 160, and has nothing to draw with no rows or no series", () => {
    const parsed = parseWidgetInput(WIDGET_SAMPLES.tokenChart);
    if (!parsed.ok) throw new Error(parsed.error);
    const sample = parsed.value.children![0]!;
    // 160 for the plot, and a line for the legend
    expect(widgetChartHeight(sample, 560)).toBe(184);
    const single = { series: [{ type: "line", dataKey: "a" }] };
    expect(widgetChartHeight(chart(single), 560)).toBe(160);
    expect(widgetChartHeight(chart({ ...single, aspectRatio: 2 }), 300)).toBe(150);
    expect(widgetChartHeight(chart({ ...single, aspectRatio: 10 }), 300)).toBe(80);
    expect(widgetChartSpec(sample)).not.toBeNull();
    expect(widgetChartSpec({ type: "Chart", id: "n1" })).toBeNull();
    expect(widgetChartSpec({ type: "Chart", id: "n1", data: [{ day: "Mon", a: 1 }], series: [] })).toBeNull();
  });
});
