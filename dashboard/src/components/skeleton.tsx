import { cn } from "@/lib/cn";

/**
 * The room that something on its way will take, so that the page does not jump when it comes. Still under
 * prefers-reduced-motion. It is announced once, by the words in it.
 */
export function Skeleton({ what, className }: { what: string; className?: string }) {
  return (
    <div role="status" aria-busy="true" data-testid="skeleton" className={cn("rounded-xl border border-edge bg-surface p-5", className)}>
      <span className="sr-only">Loading {what}…</span>
      <div aria-hidden="true" className="grid animate-pulse gap-3 motion-reduce:animate-none">
        <div className="h-5 w-48 max-w-full rounded bg-sunken" />
        <div className="h-4 w-72 max-w-full rounded bg-sunken" />
        <div className="mt-3 h-12 rounded-lg bg-sunken" />
      </div>
    </div>
  );
}
