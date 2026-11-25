import { describe, expect, it } from "vitest";
import { roundShown, shownBounds, typedValue } from "./number-field";

const FEET = 3.280839895;

describe("a number in a box", () => {
  it("shows the limits rounded as the value is", () => {
    expect(shownBounds(0.5, 100, FEET)).toEqual({ min: 1.64, max: 328.084 });
    expect(shownBounds(0.02, 0.3, 100)).toEqual({ min: 2, max: 30 });
    expect(roundShown(0.1 + 0.2)).toBe(0.3);
  });

  it("takes the limits as they are shown, and no more than the real ones", () => {
    expect(typedValue("1.64", 0.5, 100, FEET)).toBe(0.5); // a little under 0.5 m when turned back
    expect(typedValue("328.084", 0.5, 100, FEET)).toBe(100); // a little over
    expect(typedValue("1.63", 0.5, 100, FEET)).toBeNull();
    expect(typedValue("328.09", 0.5, 100, FEET)).toBeNull();
  });

  it("turns what is typed into the value's own units", () => {
    expect(typedValue(" 8 ", 0.02, 0.3, 100)).toBeCloseTo(0.08);
    expect(typedValue("", 0, 1, 1)).toBeNull();
    expect(typedValue("1e", 0, 1, 1)).toBeNull();
    expect(typedValue("0", 0, 1, 1)).toBe(0);
  });
});
