"use client";

import { CartesianGrid, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis, type TooltipContentProps } from "recharts";
import { flagNames, valueTicks, type HealthRow } from "@/lib/health";
import { describeThrottle } from "@/lib/severity";

const TICK = { fill: "var(--ink-2)", fontSize: 12 } as const;

/** One line of a chart: which figure it draws, what it is called and how it looks. */
export interface TrendLine {
  key: "temp" | "fps" | "fpsMin";
  label: string;
  color: string;
  dashed?: boolean;
}

/**
 * One line chart of the health card, drawn by Recharts, in a file of its own so that the card can load it
 * later than itself. The drawing is a stop for the Tab key (the arrow keys move the tooltip), so it has a
 * name: what the chart says.
 */
export function HealthPlot({
  rows,
  lines,
  domain,
  ticks,
  limits,
  name,
}: {
  rows: HealthRow[];
  lines: readonly TrendLine[];
  domain: [number, number];
  /** The labels to show along the bottom: round times. */
  ticks: string[];
  limits: readonly { y: number; color: string }[];
  name: string;
}) {
  return (
    <ResponsiveContainer width="100%" height="100%">
      <LineChart aria-label={name} data={rows} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
        <CartesianGrid vertical={false} stroke="var(--grid)" strokeWidth={1} />
        <XAxis dataKey="label" ticks={ticks} interval="preserveStartEnd" minTickGap={12} tickLine={false} tick={TICK} stroke="var(--baseline)" tickMargin={6} />
        <YAxis width={36} domain={domain} ticks={valueTicks(domain)} interval={0} allowDecimals={false} tickLine={false} axisLine={false} tick={TICK} />
        <Tooltip isAnimationActive={false} cursor={{ stroke: "var(--ink-3)", strokeDasharray: "3 3" }} content={(props) => <HistoryTooltip {...props} />} />
        {limits.map((limit) => (
          <ReferenceLine key={limit.y} y={limit.y} stroke={limit.color} strokeDasharray="4 4" />
        ))}
        {lines.map((line) => (
          <Line
            key={line.key}
            type="linear"
            dataKey={line.key}
            stroke={line.color}
            strokeWidth={2}
            strokeDasharray={line.dashed ? "5 4" : undefined}
            dot={false}
            activeDot={{ r: 4 }}
            connectNulls={false}
            isAnimationActive={false}
          />
        ))}
      </LineChart>
    </ResponsiveContainer>
  );
}

const number = (value: number | null, digits: number, unit: string) => (value === null ? "–" : `${value.toFixed(digits)}${unit}`);

function Item({ label, value }: { label: string; value: string }) {
  return (
    <>
      <dt className="text-ink-2">{label}</dt>
      <dd className="text-right font-medium tabular-nums text-ink">{value}</dd>
    </>
  );
}

function HistoryTooltip({ active, payload }: TooltipContentProps) {
  if (!active || !payload || payload.length === 0) return null;
  const row = payload[0]?.payload as HealthRow | undefined;
  if (!row) return null;
  const flags = flagNames(row.flags).map(describeThrottle);
  return (
    <div className="min-w-52 rounded-lg border border-edge bg-surface px-3 py-2.5 text-sm shadow-lg">
      <p className="text-ink-2">{row.title}</p>
      {row.minutes === 0 ? (
        <p className="mt-0.5 text-base font-semibold text-ink">Nothing recorded</p>
      ) : (
        <dl className="mt-1 grid grid-cols-[auto_auto] gap-x-4 gap-y-0.5">
          <Item label="Hottest" value={number(row.temp, 1, " °C")} />
          <Item label="Processor load" value={number(row.cpu, 0, "%")} />
          <Item label="Frame rate" value={row.fps === null ? "camera away" : number(row.fps, 1, " fps")} />
          {row.fpsMin !== null && <Item label="Slowest minute" value={number(row.fpsMin, 1, " fps")} />}
          <Item label="Camera uptime" value={number(row.up, 0, "%")} />
          {flags.length > 0 && <Item label="The Pi says" value={flags.join("; ")} />}
        </dl>
      )}
    </div>
  );
}
