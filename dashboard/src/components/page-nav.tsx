"use client";

import { useEffect, useRef, useState } from "react";
import { cn } from "@/lib/cn";
import { currentSection } from "@/lib/pages";

/** A card to link to: the id of its element, and the words of the link. */
export interface PageSection {
  id: string;
  label: string;
}

/**
 * A row of links to the cards of a long page, stuck under the header, with the card that is on screen
 * marked. On a phone the row scrolls sideways instead of wrapping (it stays on screen, so its height is
 * taken from the page): it fades out at an edge that has more behind it, and the marked link is kept
 * in view. `embedded` is the same row without the strip, for a page that has a toolbar of its own there.
 */
export function PageNav({ sections, label = "On this page", embedded = false }: { sections: readonly PageSection[]; label?: string; embedded?: boolean }) {
  const [current, setCurrent] = useState(sections[0]?.id ?? "");
  const list = useRef<HTMLUListElement>(null);
  const [more, setMore] = useState({ left: false, right: false });

  useEffect(() => {
    const onScroll = () => {
      const tops = sections.flatMap((section) => {
        const box = document.getElementById(section.id)?.getBoundingClientRect();
        return box ? [{ id: section.id, top: box.top }] : [];
      });
      const root = document.documentElement;
      setCurrent(currentSection(tops, { scrollY: window.scrollY, height: window.innerHeight, pageHeight: root.scrollHeight }) ?? sections[0]?.id ?? "");
    };
    const onRow = () => {
      const row = list.current;
      if (row === null) return;
      const left = row.scrollLeft > 1;
      const right = row.scrollLeft + row.clientWidth < row.scrollWidth - 1;
      setMore((was) => (was.left === left && was.right === right ? was : { left, right }));
    };
    const onSize = () => {
      onScroll();
      onRow();
    };
    onSize();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onSize);
    const row = list.current;
    row?.addEventListener("scroll", onRow, { passive: true });
    // The cards grow as their answers arrive, which moves the ones below them without a scroll.
    const grown = new ResizeObserver(onSize);
    grown.observe(document.body);
    if (row) grown.observe(row);
    return () => {
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onSize);
      row?.removeEventListener("scroll", onRow);
      grown.disconnect();
    };
  }, [sections]);

  // Keep the marked link in view within the row (and leave the page where it is, which `scrollIntoView` would not).
  useEffect(() => {
    const row = list.current;
    const link = row?.querySelector<HTMLElement>('[aria-current="location"]');
    if (!row || !link) return;
    const box = row.getBoundingClientRect();
    const at = link.getBoundingClientRect();
    if (at.left < box.left) row.scrollLeft -= box.left - at.left + 24;
    else if (at.right > box.right) row.scrollLeft += at.right - box.right + 24;
  }, [current]);

  const links = (
    <ul
      ref={list}
      className={cn("flex gap-1 overflow-x-auto [scrollbar-width:none]", embedded ? "py-0.5" : "py-2")}
      style={{ maskImage: more.left || more.right ? `linear-gradient(to right, ${more.left ? "transparent, black 2rem" : "black"}, ${more.right ? "black calc(100% - 2rem), transparent" : "black"})` : undefined }}
    >
      {sections.map((section) => (
        <li key={section.id} className="shrink-0">
          <a
            href={`#${section.id}`}
            aria-current={current === section.id ? "location" : undefined}
            className={cn(
              "inline-flex h-8 items-center whitespace-nowrap rounded-lg px-3 text-sm font-medium transition-colors -outline-offset-2 pointer-coarse:h-10",
              current === section.id ? "bg-accent-wash text-ink shadow-[inset_0_0_0_1px_var(--accent)]" : "text-ink-2 hover:bg-sunken hover:text-ink",
            )}
          >
            {section.label}
          </a>
        </li>
      ))}
    </ul>
  );
  if (embedded) {
    return (
      <nav aria-label={label} className="min-w-0 max-w-full">
        {links}
      </nav>
    );
  }
  return (
    <nav aria-label={label} className="sticky top-14 z-30 -mx-4 border-b border-edge bg-page/95 px-4 backdrop-blur sm:-mx-6 sm:px-6">
      {links}
    </nav>
  );
}
