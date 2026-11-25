/**
 * The Back button, and a swipe, leave a page without following a link, so that nothing can ask first. While
 * a page has unsaved work an extra history entry (the guard) lies over the page's own: going back then lands
 * on the same page, and the question can be put. These are the rules, apart from the browser.
 */

const GUARD = "trafficpiGuard";

/** Whether a history entry's state is that of a guard. */
export const isGuard = (state: unknown): boolean => typeof state === "object" && state !== null && (state as Record<string, unknown>)[GUARD] === true;

/** The state of a guard entry over the entry that has `state` (the router's own fields stay in it). */
export const guardState = (state: unknown): Record<string, unknown> => ({ ...(typeof state === "object" ? state : null), [GUARD]: true });

/** A move of the browser to another history entry, as far as the rules need to know it. */
export interface Pop {
  /** The entry that was left was a guard. */
  fromGuard: boolean;
  /** The entry that was arrived at: its state, and whether it is the page that is on screen. */
  state: unknown;
  samePage: boolean;
  /** Leaving the page now would lose something. */
  dirty: boolean;
  /** The visitor has just said that they want to leave. */
  leaving: boolean;
}

/**
 * What to do when the browser has moved to another history entry:
 * `pass`: nothing, it is the router's business; `stay`: nothing, and the router need not hear of it (the same
 * page); `onward`: go one entry further back, the guard was only in the way; `ask`: ask whether to leave.
 */
export function onPop({ fromGuard, state, samePage, dirty, leaving }: Pop): "pass" | "stay" | "onward" | "ask" {
  if (leaving) return "pass";
  if (samePage && isGuard(state)) return "stay";
  // A link to a part of this page (#settings) makes an entry with no state: the visitor has gone nowhere.
  if (samePage && state === null) return "pass";
  if (dirty) return "ask";
  return fromGuard && samePage ? "onward" : "pass";
}
