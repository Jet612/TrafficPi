import { describe, expect, it } from "vitest";
import { PAGES, currentPage, currentSection, isCurrentPage } from "./pages";

describe("which page an address belongs to", () => {
  it("knows the first page by its bare address, and only that", () => {
    expect(isCurrentPage("/", "/")).toBe(true);
    expect(isCurrentPage("", "/")).toBe(true);
    expect(isCurrentPage("/review/", "/")).toBe(false);
  });

  it("does not mind a trailing slash on either side", () => {
    expect(isCurrentPage("/review/", "/review/")).toBe(true);
    expect(isCurrentPage("/review", "/review/")).toBe(true);
    expect(isCurrentPage("/review/", "/review")).toBe(true);
    expect(isCurrentPage("/review//", "/review/")).toBe(true);
  });

  it("owns what is below it, but not a page whose name merely starts the same", () => {
    expect(isCurrentPage("/review/2026-10-09/", "/review/")).toBe(true);
    expect(isCurrentPage("/reviewx/", "/review/")).toBe(false);
    expect(isCurrentPage("/setup/", "/review/")).toBe(false);
  });

  it("finds the page for each address in the navigation", () => {
    for (const page of PAGES) expect(currentPage(page.href)).toBe(page);
    expect(currentPage("/nowhere/")).toBeUndefined();
  });

  it("lists the pages the owner asked for, in order, each with a folder-style address", () => {
    expect(PAGES.map((page) => page.label)).toEqual(["Live", "Review", "Data", "Setup", "System"]);
    expect(PAGES.every((page) => page.href.startsWith("/") && page.href.endsWith("/"))).toBe(true);
  });
});

describe("which section of a long page is being read", () => {
  const view = { scrollY: 500, height: 900, pageHeight: 4_000 };
  const at = (...tops: number[]) => tops.map((top, index) => ({ id: "abcd"[index]!, top }));

  it("is the last one that has passed a third of the window", () => {
    expect(currentSection(at(-700, 120, 900), view)).toBe("b");
    expect(currentSection(at(-700, 280, 900), view)).toBe("a");
  });

  it("is the first at the top of the page, however short its card is before it has its answer", () => {
    expect(currentSection(at(120, 200, 260), { ...view, scrollY: 0 })).toBe("a");
  });

  it("is the last at the bottom of the page, where a short card cannot reach the line", () => {
    expect(currentSection(at(-900, -200, 600), { ...view, scrollY: 3_100 })).toBe("c");
  });

  it("is none of none", () => {
    expect(currentSection([], view)).toBeUndefined();
  });
});
