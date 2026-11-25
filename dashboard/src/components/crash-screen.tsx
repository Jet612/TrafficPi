"use client";

import { useEffect } from "react";
import { reloadDelay } from "@/lib/auto-reload";

const KEY = "trafficpi.reloadedAt";

function lastReload(): number | null {
  try {
    const stored = Number(window.sessionStorage.getItem(KEY));
    return Number.isFinite(stored) && stored > 0 ? stored : null;
  } catch {
    return null;
  }
}

function reload(): void {
  try {
    window.sessionStorage.setItem(KEY, String(Date.now()));
  } catch {
    // not remembered: the wait before the next one is then only the short one
  }
  window.location.reload();
}

/**
 * In place of a page whose code failed: what happened, a button, and a reload by itself, because the page may be
 * on a screen nobody is standing at. It uses nothing of the page's own that could be what failed.
 */
export function CrashScreen({ error }: { error: unknown }) {
  useEffect(() => {
    console.error(error);
    const timer = setTimeout(reload, reloadDelay(lastReload(), Date.now()));
    return () => clearTimeout(timer);
  }, [error]);
  return (
    <div role="alert" data-testid="crash-screen" className="mx-auto flex max-w-sm flex-col items-center gap-4 px-4 py-16 text-center">
      <p className="text-base text-ink">This page stopped because of an error in the dashboard; it reloads by itself in a moment.</p>
      <button type="button" onClick={reload} className="inline-flex h-10 items-center rounded-lg bg-accent px-4 text-sm font-medium text-accent-ink hover:brightness-110">
        Reload
      </button>
    </div>
  );
}
