import { useState } from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { Loader2 } from "lucide-react";
import { cn } from "@/lib/cn";

/**
 * The look of a button, for a link that is shaped like one (a download, say). A button that the keyboard
 * may be on when it stops working is `aria-disabled`, not `disabled`: a browser takes the focus away
 * from a disabled button, and the next Tab would start at the top of the page. Its handler does nothing then.
 */
export const button = cva(
  "inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-lg text-sm font-medium transition-colors disabled:pointer-events-none aria-disabled:cursor-not-allowed aria-disabled:opacity-50",
  {
    variants: {
      variant: {
        // A primary button that cannot be pressed turns neutral, so that it does not look half active.
        primary:
          "bg-accent text-accent-ink hover:brightness-110 active:brightness-95 disabled:border disabled:border-edge disabled:bg-sunken disabled:text-ink-3 disabled:brightness-100 aria-disabled:border aria-disabled:border-edge aria-disabled:bg-sunken aria-disabled:text-ink-3 aria-disabled:opacity-100 aria-disabled:brightness-100",
        secondary: "border border-edge bg-surface text-ink hover:bg-sunken disabled:opacity-50",
        ghost: "text-ink-2 hover:bg-sunken hover:text-ink disabled:opacity-50",
      },
      // Under a finger (a coarse pointer) every size is at least 40 px tall.
      size: { md: "h-10 px-4", sm: "h-8 px-3 pointer-coarse:h-10" },
    },
    defaultVariants: { variant: "secondary", size: "md" },
  },
);

/** A primary button that is working keeps its colour: the spinner says it cannot be pressed again. */
const BUSY_PRIMARY =
  "aria-disabled:border-transparent aria-disabled:bg-accent aria-disabled:text-accent-ink aria-disabled:opacity-60 disabled:border-transparent disabled:bg-accent disabled:text-accent-ink disabled:opacity-60";

type Props = React.ComponentProps<"button"> & VariantProps<typeof button> & { busy?: boolean };

/**
 * A button. While it is `busy` it shows a spinner and does nothing.
 *
 * One that cannot be pressed is `disabled`, unless the keyboard is on it (it has just been pressed, and is busy, or has
 * nothing left to do): a browser takes the focus away from a disabled button, and the next Tab would start at the top
 * of the page. It is `aria-disabled` then, until the keyboard has moved on.
 */
export function Button({ className, variant, size, busy = false, disabled = false, children, onClick, onFocus, onBlur, ...props }: Props) {
  const [focused, setFocused] = useState(false);
  const off = disabled || busy;
  const soft = off && (focused || busy);
  return (
    <button
      className={cn(button({ variant, size }), busy && variant === "primary" && BUSY_PRIMARY, className)}
      {...props}
      disabled={off && !soft}
      aria-busy={busy || undefined}
      aria-disabled={soft || props["aria-disabled"] || undefined}
      onClick={off ? (event) => event.preventDefault() : onClick}
      onFocus={(event) => {
        setFocused(true);
        onFocus?.(event);
      }}
      onBlur={(event) => {
        setFocused(false);
        onBlur?.(event);
      }}
    >
      {busy && <Loader2 className="size-4 animate-spin" aria-hidden="true" />}
      {children}
    </button>
  );
}
