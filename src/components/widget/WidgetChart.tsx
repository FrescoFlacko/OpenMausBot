import { t } from "@/lib/i18n";
import type { WidgetNode } from "../../../shared/widget";
import { boxStyle } from "./widget-style";

type Series = { dataKey: string; label: string };

/** The rows and up to four series a Chart node carries, as the chart reads them. */
function readChart(node: WidgetNode): { rows: Array<Record<string, unknown>>; series: Series[]; xKey: string } {
  const rows = (Array.isArray(node.data) ? node.data as unknown[] : []).filter((row): row is Record<string, unknown> => Boolean(row) && typeof row === "object" && !Array.isArray(row));
  const series = (Array.isArray(node.series) ? node.series as unknown[] : []).flatMap((item): Series[] => {
    const record: Record<string, unknown> = item && typeof item === "object" ? item as Record<string, unknown> : {};
    return typeof record.dataKey === "string" ? [{ dataKey: record.dataKey, label: typeof record.label === "string" ? record.label : record.dataKey }] : [];
  }).slice(0, 4);
  const axis = node.xAxis && typeof node.xAxis === "object" ? node.xAxis as { dataKey?: unknown } : {};
  return { rows, series, xKey: typeof axis.dataKey === "string" ? axis.dataKey : "" };
}

const NUMBER = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });
function cell(value: unknown): string {
  if (typeof value === "number") return Number.isFinite(value) ? NUMBER.format(value) : "";
  return typeof value === "string" ? value : "";
}

/** A widget's Chart, shown as its numbers: this build draws no charts, so each row is a line of a small table. Nothing for a
 * chart with no rows or no series. */
export function WidgetChart({ node }: { node: WidgetNode }) {
  const { rows, series, xKey } = readChart(node);
  if (!rows.length || !series.length) return null;
  const { height: _height, aspectRatio: _ratio, ...box } = boxStyle(node);
  const head = "border-b border-ink/[0.08] px-2 py-1 font-medium text-ink-secondary";
  return (
    <div className="min-w-0 max-h-[400px] overflow-auto" style={box}>
      <table aria-label={t("widget.chart.label", { series: series.map((item) => item.label).join(", "), count: rows.length })} className="w-full border-collapse text-[12px] tabular-nums">
        <thead>
          <tr>
            {xKey && <th scope="col" className={`${head} text-start`}>{xKey}</th>}
            {series.map((item, index) => <th key={index} scope="col" className={`${head} text-end`}>{item.label}</th>)}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, at) => (
            <tr key={at} className="border-b border-ink/[0.04] last:border-b-0">
              {xKey && <th scope="row" className="px-2 py-1 text-start font-normal text-ink">{cell(row[xKey])}</th>}
              {series.map((item, index) => <td key={index} className="px-2 py-1 text-end text-ink">{cell(row[item.dataKey])}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
