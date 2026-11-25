/** A column of a stacked chart as Recharts gets it: the row's words, then each series' count (`c:`) and share (`s:`). */
export type DataRow = { id: string; label: string; title: string; total: number } & { [field: `${"c" | "s"}:${string}`]: number };

/** The field of a `DataRow` that holds a series' count. */
export const countField = (key: string) => `c:${key}` as const;

/** The field of a `DataRow` that holds a series' share of its column. */
export const shareField = (key: string) => `s:${key}` as const;
