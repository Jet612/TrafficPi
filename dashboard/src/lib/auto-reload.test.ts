import { describe, expect, it } from "vitest";
import { RELOAD_AFTER_MS, reloadDelay } from "./auto-reload";

describe("reloadDelay", () => {
  it("waits a moment for the first failure, and for one long after the last", () => {
    expect(reloadDelay(null, 5_000_000)).toBe(RELOAD_AFTER_MS);
    expect(reloadDelay(5_000_000 - 120_000, 5_000_000)).toBe(RELOAD_AFTER_MS);
  });

  it("reloads at most once a minute", () => {
    expect(reloadDelay(5_000_000, 5_000_000 + 2_000)).toBe(58_000);
    expect(reloadDelay(5_000_000, 5_000_000 + 55_000)).toBe(RELOAD_AFTER_MS);
  });

  it("does not wait for a time that is still to come", () => {
    expect(reloadDelay(9_000_000, 5_000_000)).toBe(RELOAD_AFTER_MS);
  });
});
