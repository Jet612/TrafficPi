"use client";

import { usePathname } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useId, useMemo, useRef } from "react";
import { guardState, isGuard, onPop } from "@/lib/leave-guard";

/** What is asked before changes are lost. */
export const LEAVE_MESSAGE = "This page has changes that are not saved. Leave without saving them?";

/** A press on Back that leads nowhere (the first entry of a tab) leaves the visitor here: guard the page again then. */
const REARM_MS = 1500;

interface Unsaved {
  /** A part of a page says whether it holds changes that leaving would lose (each part by its own `id`). */
  report: (id: string, dirty: boolean) => void;
  /** Whether it does, right now (read when a link is followed, so it needs no re-render). */
  isDirty: () => boolean;
  /** Ask whether to leave, if there is anything to lose. True when it is fine to go. */
  confirmLeave: () => boolean;
}

const UnsavedContext = createContext<Unsaved | null>(null);

/**
 * Pages are separate routes now, so following a link unmounts the page and, with it, an edit in
 * progress. This lets a page say it has unsaved work, and the navigation ask before throwing it
 * away: for a link (`confirmLeave`), for the Back button and a swipe (a history entry laid over the
 * page while there is something to lose: see lib/leave-guard.ts) and for closing or reloading the tab,
 * which the browser asks about in its own words.
 */
export function UnsavedProvider({ children }: { children: React.ReactNode }) {
  // A page can have more than one part that holds changes (the editor and the settings on Setup),
  // so each reports for itself and leaving is a loss if any of them does.
  const dirty = useRef(new Set<string>());
  const pathname = usePathname();
  const here = useRef({ path: "", url: "", state: null as unknown });
  const onGuard = useRef(false);
  const leaving = useRef(false);

  const arm = useCallback(() => {
    if (onGuard.current || dirty.current.size === 0) return;
    // (An entry made by a link to a part of the page, #settings, has no state: the page's own does for it.)
    const state = guardState(window.history.state ?? here.current.state);
    window.history.pushState(state, "");
    onGuard.current = true;
    here.current = { path: window.location.pathname, url: window.location.href, state };
  }, []);

  // Another page: the entry it has is its own (and after Back or a reload it can be a guard left there).
  useEffect(() => {
    leaving.current = false;
    onGuard.current = isGuard(window.history.state);
    here.current = { path: window.location.pathname, url: window.location.href, state: window.history.state ?? here.current.state };
    arm();
  }, [pathname, arm]);

  useEffect(() => {
    const onPopState = (event: PopStateEvent) => {
      const fromGuard = onGuard.current;
      const samePage = window.location.pathname === here.current.path;
      onGuard.current = isGuard(event.state);
      const act = onPop({ fromGuard, state: event.state, samePage, dirty: dirty.current.size > 0, leaving: leaving.current });
      if (act === "pass") return;
      if (act === "stay") {
        event.stopImmediatePropagation(); // the same page, which the router has nothing to do for
        return;
      }
      if (act === "onward") {
        event.stopImmediatePropagation();
        window.history.back();
        return;
      }
      if (window.confirm(LEAVE_MESSAGE)) {
        leaving.current = true;
        setTimeout(() => {
          leaving.current = false;
          arm();
        }, REARM_MS);
        if (!samePage) return; // the browser is there already: the router shows it
        event.stopImmediatePropagation();
        window.history.back();
        return;
      }
      event.stopImmediatePropagation();
      // Back to where the visitor was: the guard, over the page that is still on screen.
      const { url, state } = here.current;
      window.history.pushState(guardState(state), "", url);
      onGuard.current = true;
    };
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (dirty.current.size === 0 || leaving.current) return;
      event.preventDefault(); // the browser shows its own wording
      event.returnValue = "";
    };
    // Before the router's own listener, which would throw the page away.
    window.addEventListener("popstate", onPopState, true);
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => {
      window.removeEventListener("popstate", onPopState, true);
      window.removeEventListener("beforeunload", onBeforeUnload);
    };
  }, [arm]);

  const report = useCallback(
    (id: string, value: boolean) => {
      if (value) dirty.current.add(id);
      else dirty.current.delete(id);
      if (value) arm();
    },
    [arm],
  );
  const isDirty = useCallback(() => dirty.current.size > 0, []);
  const confirmLeave = useCallback(() => dirty.current.size === 0 || window.confirm(LEAVE_MESSAGE), []);
  const value = useMemo(() => ({ report, isDirty, confirmLeave }), [report, isDirty, confirmLeave]);
  return <UnsavedContext.Provider value={value}>{children}</UnsavedContext.Provider>;
}

/** The unsaved changes of the page. Throws where there is no `UnsavedProvider` above. */
export function useUnsaved(): Unsaved {
  const value = useContext(UnsavedContext);
  if (!value) throw new Error("useUnsaved needs an UnsavedProvider above it");
  return value;
}

/** Call from a page, or a part of one, with whether it has unsaved changes. */
export function useUnsavedWarning(dirty: boolean): void {
  const { report } = useUnsaved();
  const id = useId();
  useEffect(() => {
    report(id, dirty);
    return () => report(id, false);
  }, [dirty, id, report]);
}
