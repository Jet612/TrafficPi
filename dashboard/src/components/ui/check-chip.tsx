import { Check } from "lucide-react";
import { cn } from "@/lib/cn";

/**
 * A checkbox shown as a chip, for choosing among several (which kinds to show). It is a real checkbox:
 * the box is invisible and the chip draws its state, with the wash and edge that every selected thing has
 * and a check. The space for the check is always there, so that turning a chip on does not move the
 * others.
 */
export function CheckChip({
  checked,
  onChange,
  className,
  children,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <label
      className={cn(
        "relative inline-flex h-8 cursor-pointer select-none items-center gap-1.5 rounded-lg border pl-2 pr-3 text-sm font-medium transition-colors pointer-coarse:h-10 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-accent",
        // Muted words (a count beside the name) are a step darker on the wash, where the usual grey is under 4.5:1.
        checked ? "border-accent bg-accent-wash text-ink [&_.text-ink-3]:text-ink-2" : "border-edge bg-surface text-ink-2 hover:bg-sunken hover:text-ink",
        className,
      )}
    >
      {/* The box lies invisibly over the whole chip, so that a press anywhere on it (and the browser test's) is a press on the box itself. */}
      <input type="checkbox" className="absolute inset-0 size-full cursor-pointer opacity-0" checked={checked} onChange={(event) => onChange(event.target.checked)} />
      <span className="grid size-4 shrink-0 place-items-center" aria-hidden="true">
        {checked && <Check className="size-4" />}
      </span>
      {children}
    </label>
  );
}
