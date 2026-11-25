"use client";

import { useId, useState } from "react";
import { Input, Label } from "@/components/ui/input";
import { roundShown, shownBounds, typedValue } from "@/lib/number-field";

/**
 * A number that can be typed: what is in the box is kept as text while it is being typed (a "0." on
 * the way to "0.5" is not yet a number), applied as soon as it is one that is allowed, and put back
 * to the value in use when the box is left. `scale` shows a number in other units (0.08 as 8).
 */
export function NumberField({
  label,
  hint,
  value,
  min,
  max,
  step,
  scale = 1,
  unit,
  onChange,
  onCommit,
}: {
  label: string;
  /** What the number does, in the bubble of an (i) beside the label. What is wrong with it is always shown under the box. */
  hint?: string;
  value: number;
  /** The least and most allowed, in the same units as `value`. */
  min: number;
  max: number;
  step: number;
  scale?: number;
  unit?: string;
  /** A new allowed number, as typed: shown at once. */
  onChange: (value: number) => void;
  /** The box was left: one undo step. */
  onCommit: () => void;
}) {
  const id = useId();
  const hintId = useId();
  const errorId = useId();
  const shown = String(roundShown(value * scale));
  const bounds = shownBounds(min, max, scale);
  // What is typed, while it is being typed; otherwise the box shows the value in use, which also
  // follows a change from elsewhere (undo, a reset).
  const [draft, setDraft] = useState<string | null>(null);
  const text = draft ?? shown;

  const allowed = typedValue(text, min, max, scale) !== null;

  return (
    <div>
      <Label htmlFor={id} hint={hint} hintId={hintId}>
        {label}
      </Label>
      <div className="flex items-center gap-2">
        <Input
          id={id}
          type="text"
          inputMode="decimal"
          autoComplete="off"
          value={text}
          step={step}
          aria-invalid={!allowed}
          aria-describedby={[hint ? hintId : null, allowed ? null : errorId].filter(Boolean).join(" ") || undefined}
          className="w-24"
          onChange={(event) => {
            setDraft(event.target.value);
            const next = typedValue(event.target.value, min, max, scale);
            if (next !== null) onChange(next);
          }}
          onBlur={() => {
            setDraft(null);
            onCommit();
          }}
        />
        {unit && <span className="text-sm text-ink-2">{unit}</span>}
      </div>
      {!allowed && (
        <p id={errorId} className="mt-1 text-sm text-critical">
          From {bounds.min} to {bounds.max}.
        </p>
      )}
    </div>
  );
}
