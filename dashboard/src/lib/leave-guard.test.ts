import { describe, expect, it } from "vitest";
import { guardState, isGuard, onPop, type Pop } from "./leave-guard";

const pop = (over: Partial<Pop>): Pop => ({ fromGuard: true, state: { __NA: true }, samePage: true, dirty: true, leaving: false, ...over });

describe("the guard entry", () => {
  it("keeps the router's own state and is known again", () => {
    const state = guardState({ __NA: true, tree: [1] });
    expect(state).toMatchObject({ __NA: true, tree: [1] });
    expect(isGuard(state)).toBe(true);
    expect(isGuard(guardState(null))).toBe(true);
    expect([null, undefined, 3, {}, { __NA: true }].some(isGuard)).toBe(false);
  });
});

describe("onPop", () => {
  it("asks when Back, or a jump to another page, would lose something", () => {
    expect(onPop(pop({}))).toBe("ask");
    expect(onPop(pop({ samePage: false }))).toBe("ask");
    expect(onPop(pop({ samePage: false, fromGuard: false }))).toBe("ask");
  });

  it("goes on back by itself when there is nothing to lose any more", () => {
    expect(onPop(pop({ dirty: false }))).toBe("onward");
    expect(onPop(pop({ dirty: false, samePage: false }))).toBe("pass"); // a forward to another page
    expect(onPop(pop({ dirty: false, fromGuard: false }))).toBe("pass");
  });

  it("does not ask twice, nor about moving within the page", () => {
    expect(onPop(pop({ leaving: true }))).toBe("pass");
    expect(onPop(pop({ state: null }))).toBe("pass"); // #settings
    expect(onPop(pop({ state: guardState({}) }))).toBe("stay"); // back from #settings to the guard
    expect(onPop(pop({ state: guardState({}), samePage: false, dirty: false }))).toBe("pass"); // back from another page
  });
});
