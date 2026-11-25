"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";

/** Long enough to read the question, short enough that a press an hour later is not an answer to it. */
const ASK_MS = 6000;

/**
 * A button for what cannot be taken back: the first press asks, in its own place, and the second does it. Waiting,
 * leaving it or Escape takes the question away again.
 */
export function ConfirmButton({
  question,
  questionLabel,
  onConfirm,
  children,
  "aria-label": label,
  ...props
}: Omit<React.ComponentProps<typeof Button>, "onClick"> & {
  /** What the button says after the first press ("Press again to remove"). */
  question: string;
  /** The same for a screen reader, with what it is about, where the words on the button do not say it. */
  questionLabel?: string;
  onConfirm: () => void;
}) {
  const [asking, setAsking] = useState(false);
  useEffect(() => {
    if (!asking) return;
    const timer = setTimeout(() => setAsking(false), ASK_MS);
    return () => clearTimeout(timer);
  }, [asking]);
  return (
    <>
      <Button
        type="button"
        {...props}
        aria-label={asking ? questionLabel : label}
        onClick={() => {
          setAsking(!asking);
          if (asking) onConfirm();
        }}
        onBlur={() => setAsking(false)}
        onKeyDown={(event) => {
          if (event.key !== "Escape" || !asking) return;
          event.stopPropagation();
          setAsking(false);
        }}
      >
        {asking ? question : children}
      </Button>
      <span role="status" className="sr-only">
        {asking ? (questionLabel ?? question) : ""}
      </span>
    </>
  );
}
