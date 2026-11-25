import { useEffect, useRef } from "react";
import { Check, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/cn";
import { REVIEW_LABEL } from "@/lib/stops";
import type { ReviewState } from "@/lib/types";

const STATES = ["confirmed", "false_positive"] as const;
const WORD: Record<ReviewState, string> = { confirmed: "Confirm", false_positive: "False alarm" };
const ICON = { confirmed: Check, false_positive: X } as const;

/** What the two buttons mean, in one line above a list of them (on a phone they are icons alone). */
export function ReviewKey({ className }: { className?: string }) {
  return (
    <p className={cn("flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-ink-2", className)} data-testid="review-key">
      <span className="inline-flex items-center gap-1.5">
        <Check className="size-4 shrink-0" aria-hidden="true" />
        Confirm: the program got it right
      </span>
      <span className="inline-flex items-center gap-1.5">
        <X className="size-4 shrink-0" aria-hidden="true" />
        False alarm: it got it wrong
      </span>
    </p>
  );
}

/**
 * What a person makes of one pass at a stop sign: it was so (confirmed) or the program was wrong (a
 * false alarm). `what` says which pass this is, for the buttons' names.
 *
 * In a list (`compact`) an unreviewed pass has the two buttons (their words from `sm` up, icons on a
 * phone, where the words leave no room for the pass), and a reviewed one says what it was reviewed as, with an Undo; whichever was pressed, the
 * keyboard is then on what took its place. Alone (the window that opens a pass) pressing the one that
 * is set takes it back.
 */
export function ReviewButtons({
  review,
  busy,
  what,
  onReview,
  className,
  compact = false,
}: {
  review: ReviewState | null;
  busy: boolean;
  what: string;
  onReview: (pressed: ReviewState) => void;
  className?: string;
  compact?: boolean;
}) {
  const group = useRef<HTMLDivElement>(null);
  const pressed = useRef(false);
  // The button that was pressed has gone (Confirm has become Undo, or the other way round): the keyboard would be nowhere.
  useEffect(() => {
    if (busy || !pressed.current) return;
    pressed.current = false;
    if (document.activeElement === null || document.activeElement === document.body) group.current?.querySelector("button")?.focus();
  }, [busy, review]);

  // `aria-disabled` while it is being saved, not `disabled`, which would take the focus away.
  const press = (state: ReviewState) => {
    if (busy) return;
    pressed.current = true;
    onReview(state);
  };

  if (compact) {
    if (review !== null) {
      const Icon = ICON[review];
      return (
        <div ref={group} className={cn("flex items-center gap-1", className)} role="group" aria-label={`Review of the ${what}`}>
          <span className="inline-flex items-center gap-1.5 rounded-lg bg-sunken px-2.5 py-1 text-sm font-medium text-ink">
            <Icon className="size-4" aria-hidden="true" />
            {REVIEW_LABEL[review]}
          </span>
          <Button size="sm" variant="ghost" aria-disabled={busy} aria-label={`Undo the review: ${what}`} onClick={() => press(review)}>
            Undo
          </Button>
        </div>
      );
    }
    return (
      <div ref={group} className={cn("flex items-center gap-1.5", className)} role="group" aria-label={`Review of the ${what}`}>
        {STATES.map((state) => {
          const Icon = ICON[state];
          return (
            <Button
              key={state}
              size="sm"
              variant="secondary"
              aria-disabled={busy}
              aria-label={`${WORD[state]}: ${what}`}
              onClick={() => press(state)}
              className="max-sm:size-9 max-sm:px-0 max-sm:pointer-coarse:size-10 sm:gap-1.5 sm:px-2.5"
            >
              <Icon className="size-4" aria-hidden="true" />
              <span className="hidden sm:inline">{WORD[state]}</span>
            </Button>
          );
        })}
      </div>
    );
  }
  return (
    <div ref={group} className={cn("flex flex-wrap items-center gap-2", className)} role="group" aria-label={`Review of the ${what}`}>
      {STATES.map((state) => {
        const Icon = ICON[state];
        return (
          <Button
            key={state}
            size="sm"
            variant="secondary"
            aria-disabled={busy}
            aria-pressed={review === state}
            aria-label={`${WORD[state]}: ${what}`}
            onClick={() => press(state)}
            className={review === state ? "border-accent bg-accent-wash" : undefined}
          >
            <Icon className="size-4" aria-hidden="true" />
            {WORD[state]}
          </Button>
        );
      })}
      {review && <span className="sr-only">{REVIEW_LABEL[review]}</span>}
    </div>
  );
}
