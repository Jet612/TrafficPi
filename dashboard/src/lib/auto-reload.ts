/** A page that failed reloads by itself this long after it said so. */
export const RELOAD_AFTER_MS = 10_000;
/** And at most this often, so that a page that fails every time does not reload for ever. */
export const RELOAD_AT_MOST_EVERY_MS = 60_000;

/** The wait before a page that has failed may reload by itself, from when one last did (null: not that anybody knows). */
export function reloadDelay(lastMs: number | null, nowMs: number): number {
  if (lastMs === null || lastMs > nowMs) return RELOAD_AFTER_MS; // a clock that was set back is not waited for
  return Math.max(RELOAD_AFTER_MS, lastMs + RELOAD_AT_MOST_EVERY_MS - nowMs);
}
