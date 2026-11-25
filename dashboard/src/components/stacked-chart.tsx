"use client";

import { useMemo, useState } from "react";
import dynamic from "next/dynamic";
import type { LucideIcon } from "lucide-react";
import { Card, CardBody, CardHeader, CardSubtitle, CardTitle } from "@/components/ui/card";
import { ClassIcon } from "@/components/ui/class-icon";
import { Segmented } from "@/components/ui/segmented";
import { cn } from "@/lib/cn";
import { asShares, peak, trimEmptyLead, type ChartRow, type ChartSeries } from "@/lib/data";
import { formatCount } from "@/lib/format";
import { axisTicks, axisWidth, niceMax } from "@/lib/hourly";
import { countField, shareField, type DataRow } from "@/lib/stacked";

/** The charts' code is loaded with the first chart that is drawn; until then, nothing as tall (the card does not jump). */
const StackedPlot = dynamic(() => import("@/components/stacked-plot").then((module) => module.StackedPlot), { ssr: false });

/** What a `StackedChartCard` shows, and how. */
export interface StackedChartProps {
  title: string;
  subtitle?: React.ReactNode;
  rows: readonly ChartRow[];
  /** From the baseline up. */
  series: readonly ChartSeries[];
  /** What a row's total counts, singular: "vehicle". */
  unit: string;
  /** A key beside a series' name in the legend, for series whose colour must not stand alone. */
  icons?: Readonly<Record<string, LucideIcon>>;
  /** Offer the shares of each column as well as the counts. */
  shareToggle?: boolean;
  /** The series are kinds of vehicle: the key shows each kind's icon. */
  kinds?: boolean;
  /** Begin at the first column that has anything in it (a day chart of a record that began this week). */
  startAtData?: boolean;
  /** The widest a bar may be, in pixels: a column of an hourly chart is slim, one of a daily chart has room. */
  maxBar?: number;
  /** How many axis labels to skip between two that are shown. */
  interval?: number;
  emptyText: string;
  /** The heading of the table's first column. */
  firstColumn: string;
  /** What the chart says, for a screen reader. */
  summary: string;
  /** More columns for the table, after the counts. */
  extraColumns?: readonly { header: string; cell: (row: ChartRow) => string }[];
  /** The numbers on show are being replaced: dim them instead of blanking them. */
  busy?: boolean;
  testId?: string;
}

/**
 * Columns stacked by series, as a chart or as the same numbers in a table. One of these serves the
 * outcomes at the stop signs (by hour, by day) and the vehicles counted (by hour, by day).
 */
export function StackedChartCard({
  title,
  subtitle,
  rows: allRows,
  series,
  unit,
  icons,
  shareToggle = false,
  kinds = false,
  startAtData = false,
  maxBar = 48,
  interval = 0,
  emptyText,
  firstColumn,
  summary,
  extraColumns = [],
  busy = false,
  testId,
}: StackedChartProps) {
  // One control for how to look at it: the counts or the shares as a chart, or the table. (Two controls side by side read as one.)
  const [shown, setShown] = useState<"chart" | "count" | "share" | "table">(shareToggle ? "count" : "chart");
  const view = shown === "table" ? "table" : "chart";
  const shares = shown === "share";
  const columns = useMemo(() => (startAtData ? trimEmptyLead(allRows) : allRows), [allRows, startAtData]);
  const began = startAtData && columns.length < allRows.length ? columns[0]?.title : undefined;

  const data = useMemo<DataRow[]>(() => {
    const asPercent = asShares(columns);
    return columns.map((row, index) => {
      const fields: Record<string, number> = {};
      for (const one of series) {
        fields[countField(one.key)] = row.values[one.key] ?? 0;
        fields[shareField(one.key)] = asPercent[index]?.values[one.key] ?? 0;
      }
      return { id: row.id, label: row.label, title: row.title, total: row.total, ...fields };
    });
  }, [columns, series]);

  const highest = useMemo(() => peak(columns, (row) => row.total), [columns]);
  const max = shares ? 100 : niceMax(highest?.value ?? 0);
  const ticks = shares ? [0, 25, 50, 75, 100] : axisTicks(max);
  const empty = highest === null;

  return (
    <Card data-testid={testId} aria-busy={busy}>
      <CardHeader>
        {/* A long subtitle wraps, and leaves the control beside it as it is on the other cards. */}
        <div className="min-w-0 flex-1 basis-60">
          <CardTitle as="h3">{title}</CardTitle>
          {(subtitle || began) && (
            <CardSubtitle>
              {subtitle}
              {subtitle && began ? " " : ""}
              {began && `Counting began ${began}.`}
            </CardSubtitle>
          )}
        </div>
        <Segmented
          label="Show as"
          value={shown}
          options={
            shareToggle
              ? [
                  { value: "count", label: "Count" },
                  { value: "share", label: "Share" },
                  { value: "table", label: "Table" },
                ]
              : [
                  { value: "chart", label: "Chart" },
                  { value: "table", label: "Table" },
                ]
          }
          onChange={setShown}
        />
      </CardHeader>
      <CardBody className={cn("transition-opacity", busy && "opacity-60")}>
        {view === "table" ? (
          <ChartTable rows={allRows} series={series} firstColumn={firstColumn} caption={title} extraColumns={extraColumns} />
        ) : empty ? (
          // No axes around nothing: a big blank chart looks broken, and says no more than the sentence does.
          <p className="py-2 text-sm text-ink-2">{emptyText}.</p>
        ) : (
          <>
            {series.length > 1 && <Legend series={series} icons={icons} kinds={kinds} />}
            <div className="h-[260px]">
              <StackedPlot
                data={data}
                series={series}
                unit={unit}
                kinds={kinds}
                shares={shares}
                max={max}
                ticks={ticks}
                axisWidth={axisWidth(max, shares)}
                interval={interval}
                maxBar={maxBar}
                highest={highest && { label: highest.item.label, value: highest.value }}
                name={`${title}. ${summary} Switch to the table for every value.`}
              />
            </div>
          </>
        )}
      </CardBody>
    </Card>
  );
}

function Legend({ series, icons, kinds }: { series: readonly ChartSeries[]; icons?: Readonly<Record<string, LucideIcon>>; kinds: boolean }) {
  return (
    <ul className="mb-2 flex flex-wrap gap-x-4 gap-y-1 text-sm text-ink-2" aria-label="Key">
      {series.map((one) => {
        const Icon = icons?.[one.key];
        return (
          <li key={one.key} className="inline-flex items-center gap-1.5">
            {Icon ? (
              <Icon className="size-4 shrink-0" style={{ color: one.color }} aria-hidden="true" />
            ) : kinds ? (
              <ClassIcon name={one.key} />
            ) : (
              <span className="size-2.5 rounded-[3px]" style={{ background: one.color }} aria-hidden="true" />
            )}
            {one.label}
          </li>
        );
      })}
    </ul>
  );
}

/** The same numbers as the chart, for anyone who would rather read them. */
function ChartTable({
  rows,
  series,
  firstColumn,
  caption,
  extraColumns,
}: {
  rows: readonly ChartRow[];
  series: readonly ChartSeries[];
  firstColumn: string;
  caption: string;
  extraColumns: readonly { header: string; cell: (row: ChartRow) => string }[];
}) {
  return (
    <div className="max-h-[320px] overflow-auto rounded-lg border border-edge">
      <table className="w-full text-sm">
        <caption className="sr-only">{caption}</caption>
        <thead className="sticky top-0 bg-sunken text-left text-ink-2">
          <tr>
            <th scope="col" className="px-3 py-2 font-medium">{firstColumn}</th>
            {series.map((one) => (
              <th key={one.key} scope="col" className="px-3 py-2 text-right font-medium">{one.label}</th>
            ))}
            <th scope="col" className="px-3 py-2 text-right font-medium">Total</th>
            {extraColumns.map((column) => (
              <th key={column.header} scope="col" className="px-3 py-2 text-right font-medium">{column.header}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.id} className="border-t border-grid">
              <th scope="row" className="whitespace-nowrap px-3 py-1.5 text-left font-normal tabular-nums text-ink">{row.title}</th>
              {series.map((one) => (
                <td key={one.key} className="px-3 py-1.5 text-right tabular-nums text-ink">{formatCount(row.values[one.key] ?? 0)}</td>
              ))}
              <td className="px-3 py-1.5 text-right font-medium tabular-nums text-ink">{formatCount(row.total)}</td>
              {extraColumns.map((column) => (
                <td key={column.header} className="px-3 py-1.5 text-right tabular-nums text-ink">{column.cell(row)}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
