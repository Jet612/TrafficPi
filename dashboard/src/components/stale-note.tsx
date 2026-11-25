"use client";

import { Button } from "@/components/ui/button";
import { StatusBadge } from "@/components/ui/status";
import { useStats } from "@/components/stats-provider";
import { staleText } from "@/lib/format";

/**
 * What a card says while its numbers cannot be renewed: they are the last that could be fetched, and since when.
 * Nothing while they can be (`error` is null), nor before there were any (the card then says that they could not be loaded).
 */
export function StaleNote({ error, updatedAt, className }: { error: unknown; updatedAt: number | null; className?: string }) {
  const zone = useStats().today?.timezone ?? null;
  if (error === null || error === undefined || updatedAt === null) return null;
  return (
    <span role="status" data-testid="stale-note" className={className}>
      <StatusBadge level="warning">{staleText(updatedAt, zone)}</StatusBadge>
    </span>
  );
}

/** A sentence for something that could not be loaded, and a button that tries again. */
export function LoadFailed({ what, retry }: { what: string; retry: () => void }) {
  return (
    <p role="alert" className="flex flex-wrap items-center gap-x-3 gap-y-2 text-sm text-ink-2">
      {what} could not be loaded.
      <Button type="button" size="sm" onClick={retry}>
        Try again
      </Button>
    </p>
  );
}
