/** A number as a box shows it: at most three decimals. */
export const roundShown = (value: number): number => Math.round(value * 1000) / 1000;

/** The least and the most that a box takes, as it shows them (0.5 m is 1.64 ft, not 1.6404199475 ft). */
export function shownBounds(min: number, max: number, scale: number): { min: number; max: number } {
  return { min: roundShown(min * scale), max: roundShown(max * scale) };
}

/**
 * What was typed as a value, in its own units, if it is a number the box takes; null otherwise. The limits
 * themselves are taken, as they are shown, and are the limits: a rounded one is not let past the real one.
 */
export function typedValue(text: string, min: number, max: number, scale: number): number | null {
  const typed = text.trim() === "" ? Number.NaN : Number(text);
  const shown = shownBounds(min, max, scale);
  if (!Number.isFinite(typed) || typed < shown.min || typed > shown.max) return null;
  return Math.min(max, Math.max(min, typed / scale));
}
