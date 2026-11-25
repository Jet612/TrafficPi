"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";
import { ChartColumn, CircleDashed, CircleX, ClipboardCheck, Cpu, LogOut, SlidersHorizontal, TriangleAlert, UserRound, Video, type LucideIcon } from "lucide-react";
import { Logo } from "@/components/logo";
import { Button } from "@/components/ui/button";
import { useLiveSelector } from "@/components/live-provider";
import { useSession } from "@/components/session";
import { useStats } from "@/components/stats-provider";
import { useUnsaved } from "@/components/unsaved";
import { cn } from "@/lib/cn";
import { deriveStatus, type HeaderStatus } from "@/lib/connection-status";
import { zoneChip, zoneName } from "@/lib/format";
import { useNow } from "@/lib/hooks";
import { PAGES, isCurrentPage, type PageInfo } from "@/lib/pages";

const sameStatus = (a: HeaderStatus, b: HeaderStatus) =>
  a.level === b.level && a.label === b.label && a.extra === b.extra && a.detail === b.detail;
const selectStatus = (snapshot: Parameters<typeof deriveStatus>[0]) => deriveStatus(snapshot);

const PAGE_ICON: Record<string, LucideIcon> = {
  "/": Video,
  "/review/": ClipboardCheck,
  "/data/": ChartColumn,
  "/setup/": SlidersHorizontal,
  "/system/": Cpu,
};

/** The header stays at the top of the window, and what sticks under it (a page's own toolbar) starts below it. */
export const HEADER_HEIGHT = "3.5rem";

/**
 * The header, in two layouts: from `lg` (1024 px) the pages, the name and Sign out are in it; below that
 * (a phone, a tablet held upright, a desktop window zoomed to 200%) the pages are a bar at the bottom
 * of the window and the name and Sign out are behind one button. The row never has to squeeze the status.
 */
export function Header() {
  const { username, signOut } = useSession();
  const { confirmLeave } = useUnsaved();
  const status = useLiveSelector(selectStatus, sameStatus);
  return (
    <>
      <header className="sticky top-0 z-40 border-b border-edge bg-surface">
        <div className="mx-auto flex h-14 max-w-(--shell) items-center gap-3 px-4 sm:px-6">
          <div className="flex items-center gap-2.5">
            <Logo className="size-8 text-accent" />
            <p className="hidden text-lg font-semibold sm:block">TrafficPi</p>
          </div>
          {/* In a small window the pages are in a bar at the bottom of the screen (below), where a thumb reaches. */}
          <div className="hidden flex-1 justify-center lg:flex">
            <PageNav variant="top" />
          </div>
          <div className="ml-auto flex min-w-0 items-center gap-2 sm:gap-3 lg:ml-0">
            <StatusPill status={status} />
            <ZoneChip />
            <span className="hidden max-w-32 truncate text-sm text-ink-2 lg:inline">{username}</span>
            <Button
              variant="ghost"
              size="sm"
              className="hidden lg:inline-flex"
              onClick={() => {
                if (confirmLeave()) void signOut();
              }}
            >
              <LogOut className="size-4" aria-hidden="true" />
              Sign out
            </Button>
            <AccountMenu username={username} onSignOut={() => confirmLeave() && void signOut()} />
          </div>
        </div>
      </header>
      <PageNav variant="bottom" />
    </>
  );
}

/**
 * A panel that a button in the header opens under itself. Escape and leaving it with the keyboard close
 * it, and Escape gives the focus back to the button; so does a press elsewhere, which keeps its own focus.
 */
function usePanel() {
  const [open, setOpen] = useState(false);
  const wrapper = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panelId = useId();
  useEffect(() => {
    if (!open) return;
    const onPress = (event: PointerEvent) => {
      if (!(event.target instanceof Node) || !wrapper.current?.contains(event.target)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setOpen(false);
      trigger.current?.focus();
    };
    const onFocus = (event: FocusEvent) => {
      if (event.target instanceof Node && !wrapper.current?.contains(event.target)) setOpen(false);
    };
    document.addEventListener("pointerdown", onPress);
    document.addEventListener("keydown", onKey);
    document.addEventListener("focusin", onFocus);
    return () => {
      document.removeEventListener("pointerdown", onPress);
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("focusin", onFocus);
    };
  }, [open]);
  return { open, toggle: () => setOpen((was) => !was), wrapper, trigger, panelId };
}

/**
 * What the connection and the Pi are doing, as one pill: a pulsing dot and LIVE while all is well, an
 * icon and the trouble otherwise. Its words may take two lines, and are never cut off. With more to
 * say (the camera's error), the pill is a button that opens it: a tooltip is no use to a finger.
 */
function StatusPill({ status }: { status: HeaderStatus }) {
  const { open, toggle, wrapper, trigger, panelId } = usePanel();
  const live = status.level === "good";
  const look = cn(
    "inline-flex min-h-8 min-w-0 items-center gap-2 rounded-full border py-1 pl-2.5 pr-3 text-left text-sm text-ink",
    status.level === "warning" && "border-warning/60 bg-[color-mix(in_oklab,var(--warning)_16%,var(--surface))]",
    status.level === "critical" && "border-critical/60 bg-[color-mix(in_oklab,var(--critical)_14%,var(--surface))]",
    status.level !== "warning" && status.level !== "critical" && "border-edge bg-sunken",
  );
  const content = (
    <>
      {status.level === "good" ? (
        <span className="relative flex size-2.5 shrink-0" aria-hidden="true">
          <span className="absolute inline-flex size-full animate-ping rounded-full bg-good opacity-60" />
          <span data-mark className="relative inline-flex size-2.5 rounded-full bg-good" />
        </span>
      ) : status.level === "warning" ? (
        <TriangleAlert className="size-4 shrink-0 text-warning" aria-hidden="true" />
      ) : status.level === "critical" ? (
        <CircleX className="size-4 shrink-0 text-critical" aria-hidden="true" />
      ) : (
        <CircleDashed className="size-4 shrink-0 text-ink-3" aria-hidden="true" />
      )}
      <span data-testid="status-text" className={cn("min-w-0 leading-tight", live && "font-semibold uppercase tracking-wide")}>
        {status.label}
      </span>
      {status.extra && <span className="shrink-0 leading-tight tabular-nums text-ink-2">{status.extra}</span>}
    </>
  );
  return (
    <div ref={wrapper} className="min-w-0 lg:relative">
      {/* Only the state is announced to a screen reader; the changing frame rate is not. */}
      <span role="status" className="sr-only">
        {status.label}
      </span>
      {status.detail === undefined ? (
        <span className={look}>{content}</span>
      ) : (
        <button ref={trigger} type="button" aria-expanded={open} aria-controls={panelId} title={status.detail} onClick={toggle} className={cn(look, "pointer-coarse:min-h-10")}>
          {content}
        </button>
      )}
      {open && status.detail !== undefined && (
        <div id={panelId} className="absolute right-4 top-full z-50 mt-2 w-72 max-w-[calc(100vw-2rem)] rounded-lg border border-edge bg-surface p-3 text-sm shadow-lg lg:right-0">
          <p className="font-medium text-ink">{status.label}</p>
          <p className="mt-0.5 break-words text-ink-2">{status.detail}</p>
        </div>
      )}
    </div>
  );
}

/** The zone every time on the page is in, said once and small ("ET"); its full name is in the tooltip. */
function ZoneChip() {
  const zone = useStats().today?.timezone;
  const now = useNow(60_000);
  if (!zone || now === 0) return null;
  return (
    <span
      className="inline-flex h-6 shrink-0 items-center rounded-md border border-edge px-1.5 text-xs font-medium text-ink-2"
      title={`Times are in ${zoneName(zone)}`}
    >
      <span className="sr-only">Time zone: </span>
      {zoneChip(zone, now)}
    </span>
  );
}

/** In a small window, the name and Sign out are behind one button, so that the header is one row. */
function AccountMenu({ username, onSignOut }: { username: string | null; onSignOut: () => void }) {
  const { open, toggle, wrapper, trigger, panelId } = usePanel();
  const zone = useStats().today?.timezone;
  return (
    <div ref={wrapper} className="relative lg:hidden">
      <button
        ref={trigger}
        type="button"
        aria-label="Account"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={toggle}
        className="grid size-10 place-items-center rounded-lg text-ink-2 transition-colors hover:bg-sunken hover:text-ink"
      >
        <UserRound className="size-5" aria-hidden="true" />
      </button>
      {open && (
        <div id={panelId} className="absolute right-0 top-full z-50 mt-2 w-60 rounded-lg border border-edge bg-surface p-2 shadow-lg">
          {username && <p className="truncate px-2 py-1 text-sm text-ink-2">Signed in as {username}</p>}
          {zone && <p className="px-2 py-1 text-sm text-ink-2">Times are in {zoneName(zone)}</p>}
          <Button variant="ghost" className="mt-1 w-full justify-start px-2" onClick={onSignOut}>
            <LogOut className="size-4" aria-hidden="true" />
            Sign out
          </Button>
        </div>
      )}
    </div>
  );
}

/**
 * The pages: a row of links in the header, or, in a small window, a bar of icons fixed to its bottom. The
 * current page has the wash and the edge of every chosen thing, not a colour alone. Nothing is fetched
 * ahead (`prefetch`): a page's code is loaded when it is opened, so that Live does not load the charts.
 */
function PageNav({ variant }: { variant: "top" | "bottom" }) {
  const pathname = usePathname();
  const { confirmLeave } = useUnsaved();
  const bottom = variant === "bottom";
  const link = (page: PageInfo) => {
    const current = isCurrentPage(pathname, page.href);
    const Icon = PAGE_ICON[page.href];
    return (
      <li key={page.href} className={bottom ? "flex" : undefined}>
        <Link
          href={page.href}
          prefetch={false}
          aria-current={current ? "page" : undefined}
          onClick={(event) => {
            if (!current && !confirmLeave()) event.preventDefault();
          }}
          className={cn(
            "transition-colors",
            bottom
              ? "flex w-full flex-col items-center justify-center gap-1 pb-2 pt-1.5 text-xs"
              : "inline-flex h-9 items-center rounded-lg px-3 text-sm font-medium",
            bottom ? (current ? "font-semibold text-ink" : "font-medium text-ink-2") : current ? "bg-sunken text-ink" : "text-ink-2 hover:bg-sunken hover:text-ink",
          )}
        >
          {bottom && Icon && (
            <span className={cn("grid h-7 w-14 place-items-center rounded-full", current && "bg-accent-wash text-accent shadow-[inset_0_0_0_1px_var(--accent)]")} aria-hidden="true">
              <Icon className="size-5" />
            </span>
          )}
          {page.label}
        </Link>
      </li>
    );
  };
  return (
    <nav
      aria-label="Pages"
      className={bottom ? "fixed inset-x-0 bottom-0 z-40 border-t border-edge bg-surface pb-[env(safe-area-inset-bottom)] lg:hidden" : undefined}
    >
      <ul className={bottom ? "mx-auto grid max-w-md grid-cols-5" : "-mx-1 flex gap-1"}>{PAGES.map(link)}</ul>
    </nav>
  );
}
