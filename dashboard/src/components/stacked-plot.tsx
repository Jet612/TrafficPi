"use client";

import { Bar, BarChart, BarStack, CartesianGrid, ReferenceDot, ResponsiveContainer, Tooltip, XAxis, YAxis, type TooltipContentProps } from "recharts";
import { ClassIcon } from "@/components/ui/class-icon";
import type { ChartSeries } from "@/lib/data";
import { formatCount } from "@/lib/format";
import { countField, shareField, type DataRow } from "@/lib/stacked";

const TICK = { fill: "var(--ink-2)", fontSize: 12 } as const;

const percent = (n: number) => `${Math.round(n)}%`;
const plural = (n: number, unit: string) => `${formatCount(n)} ${unit}${n === 1 ? "" : "s"}`;

/**
 * The columns of a `StackedChartCard`, drawn by Recharts, in a file of its own so that the card can load
 * it later than itself. The drawing is a stop for the Tab key (the arrow keys move the tooltip), so it has a
 * name: what the chart says.
 */
export function StackedPlot({
  data,
  series,
  unit,
  kinds,
  shares,
  max,
  ticks,
  axisWidth,
  interval,
  maxBar,
  highest,
  name,
}: {
  data: readonly DataRow[];
  /** From the baseline up. */
  series: readonly ChartSeries[];
  unit: string;
  kinds: boolean;
  /** Draw the shares of each column, not the counts. */
  shares: boolean;
  max: number;
  ticks: readonly number[];
  axisWidth: number;
  interval: number;
  maxBar: number;
  /** The column that gets its number written over it. */
  highest: { label: string; value: number } | null;
  name: string;
}) {
  return (
    <ResponsiveContainer width="100%" height="100%">
      <BarChart aria-label={name} data={[...data]} margin={{ top: 22, right: 4, bottom: 0, left: 0 }} barCategoryGap="22%">
        <CartesianGrid vertical={false} stroke="var(--grid)" strokeWidth={1} />
        <XAxis dataKey="label" interval={interval} tickLine={false} tick={TICK} stroke="var(--baseline)" tickMargin={6} />
        <YAxis
          width={axisWidth}
          domain={[0, max]}
          ticks={[...ticks]}
          allowDecimals={false}
          tickLine={false}
          axisLine={false}
          tick={TICK}
          tickFormatter={(value: number) => (shares ? `${value}%` : formatCount(value))}
        />
        <Tooltip
          isAnimationActive={false}
          cursor={{ fill: "var(--ink)", fillOpacity: 0.06 }}
          content={(props) => <ChartTooltip {...props} series={series} unit={unit} kinds={kinds} />}
        />
        <BarStack radius={[4, 4, 0, 0]}>
          {series.map((one) => (
            <Bar
              key={one.key}
              dataKey={shares ? shareField(one.key) : countField(one.key)}
              fill={one.color}
              stroke="var(--surface)"
              strokeWidth={2}
              maxBarSize={maxBar}
              isAnimationActive={false}
            />
          ))}
        </BarStack>
        {!shares && highest && (
          <ReferenceDot
            x={highest.label}
            y={highest.value}
            r={0}
            stroke="none"
            label={{ value: formatCount(highest.value), position: "top", fill: "var(--ink)", fontSize: 12, fontWeight: 600 }}
          />
        )}
      </BarChart>
    </ResponsiveContainer>
  );
}

/** What a column is made of, with the top of the stack first. */
function ChartTooltip({ active, payload, series, unit, kinds }: TooltipContentProps & { series: readonly ChartSeries[]; unit: string; kinds: boolean }) {
  if (!active || !payload || payload.length === 0) return null;
  const row = payload[0]?.payload as DataRow | undefined;
  if (!row) return null;
  const present = [...series].reverse().filter((one) => (row[countField(one.key)] ?? 0) > 0); // the top of the stack first
  return (
    <div className="min-w-48 rounded-lg border border-edge bg-surface px-3 py-2.5 text-sm shadow-lg">
      <p className="text-ink-2">{row.title}</p>
      <p className="mt-0.5 text-base font-semibold text-ink">{row.total === 0 ? `No ${unit}s` : plural(row.total, unit)}</p>
      {present.length > 0 && (
        <ul className="mt-1.5 flex flex-col gap-1">
          {present.map((one) => (
            <li key={one.key} className="flex items-center gap-2">
              {kinds ? <ClassIcon name={one.key} /> : <span className="h-[3px] w-3 shrink-0 rounded-full" style={{ background: one.color }} aria-hidden="true" />}
              <span className="text-ink-2">{one.label}</span>
              <span className="ml-auto pl-3 font-medium tabular-nums text-ink">
                {formatCount(row[countField(one.key)] ?? 0)}
                <span className="ml-1.5 font-normal text-ink-2">{percent(row[shareField(one.key)] ?? 0)}</span>
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
