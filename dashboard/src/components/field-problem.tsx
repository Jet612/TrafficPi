/** What is wrong with a field, under it. Give the field `aria-describedby` with this id, and `aria-invalid`. Nothing when nothing is. */
export function FieldProblem({ id, children }: { id: string; children: React.ReactNode }) {
  if (children === null || children === undefined || children === "") return null;
  return (
    <p id={id} className="mt-1.5 text-sm text-critical">
      {children}
    </p>
  );
}

/** The ids that describe a field: its explanation, and what is wrong with it if something is. */
export const describedBy = (hintId: string | null, problemId: string, problem: string | null | undefined): string | undefined =>
  [hintId, problem ? problemId : null].filter(Boolean).join(" ") || undefined;
